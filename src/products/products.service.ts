import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  OnModuleInit,
} from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto, UpdateProductMediaDto } from './dto/update-product.dto';
import { Product, Prisma } from '@prisma/client';
import {
  rankPopularity,
  type ActivityCounts,
  POPULARITY_WINDOW_DAYS,
  TRENDING_WINDOW_DAYS,
} from './popularity';

let statsCache: { data: any[]; timestamp: number } | null = null;
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes
import { modelKey } from './model-key';
import { QRCodeService } from './qr-code.service';
import { EventsGateway } from '../events/events.gateway';

@Injectable()
export class ProductsService implements OnModuleInit {
  constructor(
    private prisma: PrismaService,
    private qrCodeService: QRCodeService,
    private eventsGateway: EventsGateway,
  ) {}

  invalidateStatsCache() {
    statsCache = null;
  }

  /** Up to 5 non-deleted products whose model number matches ignoring case/punctuation/spaces. */
  async findSimilar(modelNumber: string, excludeId?: string) {
    const key = modelKey(modelNumber);
    if (!key) return [];
    const exclude = excludeId || null;
    return this.prisma.$queryRaw<
      Array<{
        id: string;
        name: string | null;
        modelNumber: string;
        seriesName: string | null;
        image: string | null;
        thumbnail: string | null;
        isDormant: boolean;
      }>
    >`
      SELECT "id", "name", "modelNumber", "seriesName", "image", "thumbnail", "isDormant"
      FROM "products"
      WHERE "deletedAt" IS NULL
        AND regexp_replace(lower("modelNumber"), '[^a-z0-9]', '', 'g') = ${key}
        AND (${exclude}::text IS NULL OR "id" <> ${exclude}::text)
      ORDER BY "isDormant" ASC, "modelNumber" ASC
      LIMIT 5
    `;
  }

  async findAllWithStats() {
    if (statsCache && Date.now() - statsCache.timestamp < CACHE_TTL) {
      return statsCache.data;
    }
    const thirtyDaysAgo = new Date();
    thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);

    const salesPromise = this.salesTotals(thirtyDaysAgo);
    salesPromise.catch(() => {}); // awaited below; avoids an unhandled rejection while other queries run
    const products = await this.prisma.product.findMany({
      where: { deletedAt: null },
      select: {
        id: true,
        name: true,
        modelNumber: true,
        seriesName: true,
        priority: true,
        thumbnail: true,
        image: true,
        images: true,
        cartonLabel: true,
        machineArtwork: true,
        brochureUrl: true,
        brochure: true,
        lqip: true,
        instagramLink: true,
        youtubeLink: true,
        badge: true,
        isFavorite: true,
        createdAt: true,
        category: {
          select: { id: true, name: true }
        },
      }
    });

    // Badges are best-effort: if the counts fail, the media library still loads without them.
    const counts = await this.activityCounts().catch(err => {
      console.error('[ProductsService] popularity counts failed:', err?.message || err);
      return new Map<string, ActivityCounts>();
    });
    const popularity = rankPopularity(products.map(p => p.id), counts);

    const sales = await salesPromise;
    const none = { totalSold: 0, trendingSold: 0, totalRevenue: 0, totalQuoted: 0 };

    const data = products.map(p => {
      const pop = popularity.get(p.id)!;
      const totals = sales.get(p.id) ?? none;

      return {
        ...p,
        badge: pop.badge,
        popularity: pop,
        totalSold: totals.totalSold,
        trendingSold: totals.trendingSold,
        totalRevenue: totals.totalRevenue,
        totalQuoted: totals.totalQuoted
      };
    });

    statsCache = { data, timestamp: Date.now() };
    return data;
  }

  /**
   * Per-product sales totals, summed in the database:
   * - totalSold / trendingSold: |quantity| of OUT stock transactions (all time / since `trendingSince`)
   * - totalRevenue: split quantity x rate on CONFIRMED or COMPLETED sales orders
   * - totalQuoted: number of quotation items for the product
   */
  private async salesTotals(trendingSince: Date) {
    const [sold, revenue, quoted] = await Promise.all([
      this.prisma.$queryRaw<{ productId: string; total: bigint | null; trending: bigint | null }[]>`
        SELECT "productId",
               SUM(ABS("quantity")) AS total,
               SUM(ABS("quantity")) FILTER (WHERE "date" >= ${trendingSince}) AS trending
        FROM "stock_transactions"
        WHERE "transactionType" = 'OUT'
        GROUP BY "productId"`,
      this.prisma.$queryRaw<{ productId: string; revenue: Prisma.Decimal | null }[]>`
        SELECT qi."productId", SUM(dsi."quantity" * qi."rate") AS revenue
        FROM "dispatch_split_items" dsi
        JOIN "dispatch_splits" ds ON ds."id" = dsi."dispatchSplitId"
        JOIN "sales_orders" so ON so."id" = ds."salesOrderId"
        JOIN "quotation_items" qi ON qi."id" = dsi."quotationItemId"
        WHERE so."status" IN ('COMPLETED', 'CONFIRMED')
          AND qi."productId" IS NOT NULL
        GROUP BY qi."productId"`,
      this.prisma.quotationItem.groupBy({
        by: ['productId'],
        where: { productId: { not: null } },
        _count: { _all: true },
      }),
    ]);

    const totals = new Map<string, { totalSold: number; trendingSold: number; totalRevenue: number; totalQuoted: number }>();
    const entry = (id: string) => {
      let e = totals.get(id);
      if (!e) totals.set(id, (e = { totalSold: 0, trendingSold: 0, totalRevenue: 0, totalQuoted: 0 }));
      return e;
    };
    for (const r of sold) {
      entry(r.productId).totalSold = Number(r.total ?? 0);
      entry(r.productId).trendingSold = Number(r.trending ?? 0);
    }
    for (const r of revenue) entry(r.productId).totalRevenue = Number(r.revenue ?? 0);
    for (const r of quoted) if (r.productId) entry(r.productId).totalQuoted = r._count._all;
    return totals;
  }

  /** Shares and quotation appearances per product over the popularity windows. */
  private async activityCounts(): Promise<Map<string, ActivityCounts>> {
    const day = 24 * 60 * 60 * 1000;
    const since180 = new Date(Date.now() - POPULARITY_WINDOW_DAYS * day);
    const since7 = new Date(Date.now() - TRENDING_WINDOW_DAYS * day);

    const [shares180, shares7, quotes] = await Promise.all([
      this.prisma.productShareEvent.groupBy({
        by: ['productId'],
        where: { createdAt: { gte: since180 } },
        _count: { _all: true },
      }),
      this.prisma.productShareEvent.groupBy({
        by: ['productId'],
        where: { createdAt: { gte: since7 } },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<{ productId: string; q180: bigint; q7: bigint }[]>`
        SELECT qi."productId",
               COUNT(DISTINCT qi."quotationId") AS q180,
               COUNT(DISTINCT qi."quotationId") FILTER (WHERE q."createdAt" >= ${since7}) AS q7
        FROM "quotation_items" qi
        JOIN "quotations" q ON q."id" = qi."quotationId"
        WHERE q."createdAt" >= ${since180}
          AND q."deletedAt" IS NULL
          AND qi."productId" IS NOT NULL
        GROUP BY qi."productId"`,
    ]);

    const counts = new Map<string, ActivityCounts>();
    const entry = (id: string) => {
      let e = counts.get(id);
      if (!e) counts.set(id, (e = { shares180: 0, shares7: 0, quotes180: 0, quotes7: 0 }));
      return e;
    };
    for (const s of shares180) entry(s.productId).shares180 = s._count._all;
    for (const s of shares7) entry(s.productId).shares7 = s._count._all;
    for (const q of quotes) {
      entry(q.productId).quotes180 = Number(q.q180);
      entry(q.productId).quotes7 = Number(q.q7);
    }
    return counts;
  }

  /** Logs one share per product (deduped) and refreshes the badges. */
  async recordShares(productIds: string[], source?: string, userId?: string) {
    const ids = Array.from(new Set(productIds));
    const existing = await this.prisma.product.findMany({
      where: { id: { in: ids }, deletedAt: null },
      select: { id: true },
    });
    if (existing.length === 0) return { recorded: 0 };
    await this.prisma.productShareEvent.createMany({
      data: existing.map(p => ({ productId: p.id, source, userId })),
    });
    this.invalidateStatsCache();
    return { recorded: existing.length };
  }

  async onModuleInit() {
    console.log('[ProductsService] Running product name migration...');
    const productsToUpdate = await this.prisma.product.findMany({
      where: {
        OR: [
          { name: null },
          { name: '' }
        ]
      }
    });
    
    if (productsToUpdate.length > 0) {
      console.log(`[ProductsService] Found ${productsToUpdate.length} products to migrate names for.`);
      for (const product of productsToUpdate) {
        await this.prisma.product.update({
          where: { id: product.id },
          data: { name: product.modelNumber }
        });
      }
      console.log('[ProductsService] Product name migration complete.');
    }
  }

  async findAll(filters?: {
    search?: string;
    productType?: string;
    categoryId?: string;
    page?: number;
    limit?: number;
  }): Promise<{ data: any[]; total: number }> {
    let searchIds: string[] | undefined;

    if (filters?.search) {
      const rawMatches = await this.prisma.$queryRaw<{id: string}[]>`
        SELECT id FROM "products"
        WHERE "deletedAt" IS NULL
        AND (
          "name" ILIKE ${'%' + filters.search + '%'} OR
          "modelNumber" ILIKE ${'%' + filters.search + '%'} OR
          "seriesName" ILIKE ${'%' + filters.search + '%'} OR
          array_to_string("keyword", ' ') ILIKE ${'%' + filters.search + '%'}
        )
      `;
      searchIds = rawMatches.map(m => m.id);
    }

    const where: Prisma.ProductWhereInput = {
      deletedAt: null,
      ...(searchIds && { id: { in: searchIds } }),
      ...(filters?.productType && { productType: filters.productType }),
      ...(filters?.categoryId && { categoryId: filters.categoryId }),
    };

    const [data, total] = await Promise.all([
      this.prisma.product.findMany({
        where,
        skip: (filters?.page || 0) * (filters?.limit || 50),
        take: filters?.limit || 50,
        orderBy: { srNo: 'asc' },
        select: {
          id: true,
          srNo: true,
          priority: true,
          name: true,
          modelNumber: true,
          seriesName: true,
          thumbnail: true,
          price: true,
          image: true,
          images: true,
          qrCode: true,
          todaysStock: true,
          stockPlus360Days: true,
          cartonLabel: true,
          machineArtwork: true,
          brochure: true,
          brochureUrl: true,
          instagramLink: true,
          youtubeLink: true,
          badge: true,
          isFavorite: true,
          lqip: true,
          keyword: true,
          packagingDescription: true,
          mrpStickers: true,
          customDeclarations: true,
          cousinMachine: true,
          orderTogether: true,
          swapMachine: true,
          brand: true,
          warranty: true,
          notes: true,
          productType: true,
          categoryId: true,
          category: {
            select: { id: true, name: true },
          },
        },
      }),
      this.prisma.product.count({ where }),
    ]);

    // Fetch opening stock from transactions for the returned products
    if (data.length > 0) {
      const productIds = data.map(p => p.id);
      const openingStocks = await this.prisma.stockTransaction.groupBy({
        by: ['productId'],
        where: {
          productId: { in: productIds },
          referenceType: 'OPENING_STOCK',
        },
        _sum: {
          quantity: true,
        },
      });

      const openingStockMap = new Map();
      openingStocks.forEach(os => {
        openingStockMap.set(os.productId, os._sum.quantity || 0);
      });

      const enrichedData = data.map(p => ({
        ...p,
        openingStockQty: openingStockMap.get(p.id) || 0,
      }));

      return { data: enrichedData, total };
    }

    return { data, total };
  }

  async findOne(id: string): Promise<Product | null> {
    return this.prisma.product.findUnique({
      where: { id },
      include: {
        category: true,
      },
    });
  }

  async create(data: CreateProductDto): Promise<Product> {
    // Validate price
    if (data.price !== undefined && data.price < 0) {
      throw new BadRequestException('Price must be greater than or equal to 0');
    }

    // Validate priority
    if (data.priority !== undefined && data.priority < 0) {
      throw new BadRequestException(
        'Priority must be greater than or equal to 0',
      );
    }

    // Validate arrays don't exceed limits
    if (data.images && data.images.length > 5) {
      throw new BadRequestException('Maximum 5 images allowed');
    }

    // Validate model number uniqueness (required field)
    const existingProduct = await this.prisma.product.findFirst({
      where: {
        modelNumber: data.modelNumber,
        deletedAt: null,
      },
    });

    if (existingProduct) {
      throw new ConflictException(
        'Product with this model number already exists',
      );
    }

    // Get next srNo globally
    const lastProduct = await this.prisma.product.findFirst({
      orderBy: { srNo: 'desc' },
    });

    const srNo = (lastProduct?.srNo || 0) + 1;

    const { todaysStock, ...safeData } = data as any;

    const productData = {
      ...safeData,
      srNo,
      priority: safeData.priority || 1,
      cousinMachine: safeData.cousinMachine || [],
      orderTogether: safeData.orderTogether || [],
      swapMachine: safeData.swapMachine || [],
      todaysStock: 0,
    };

    console.log('[ProductsService.create] Creating product with data:', {
      modelNumber: productData.modelNumber,
      name: productData.name,
      srNo: productData.srNo,
      priority: productData.priority,
      hasId: false, // Will be generated by Prisma
      dataKeys: Object.keys(productData),
    });

    const createdProduct = await this.prisma.product.create({
      data: productData as Prisma.ProductUncheckedCreateInput,
    });
    this.invalidateStatsCache();

    console.log('[ProductsService.create] Product created successfully:', {
      id: createdProduct.id,
      idType: typeof createdProduct.id,
      srNo: createdProduct.srNo,
      srNoType: typeof createdProduct.srNo,
      modelNumber: createdProduct.modelNumber,
      name: createdProduct.name,
      priority: createdProduct.priority,
      priorityType: typeof createdProduct.priority,
      allFields: Object.keys(createdProduct),
      product: createdProduct,
    });

    // Generate QR code if model number exists (it's now always required)
    if (createdProduct.modelNumber) {
      try {
        const qrCodePath = await this.qrCodeService.generateProductQRCode(
          createdProduct.id,
          createdProduct.modelNumber,
        );

        // Update product with QR code path
        return this.prisma.product.update({
          where: { id: createdProduct.id },
          data: { qrCode: qrCodePath },
        });
      } catch (error) {
        console.error(
          '[ProductsService.create] Failed to generate QR code:',
          error,
        );
        // Return product without QR code if generation fails
        return createdProduct;
      }
    }

    // Return product without QR code if model number is null
    return createdProduct;
  }

  async saveOpeningStock(dto: import('./dto/opening-stock.dto').BatchOpeningStockDto): Promise<void> {
    await this.prisma.$transaction(async (prisma) => {
      for (const item of dto.data) {
        // Delete existing OPENING_STOCK transactions for this product
        await prisma.stockTransaction.deleteMany({
          where: {
            productId: item.productId,
            referenceType: 'OPENING_STOCK',
          },
        });

        // Create new OPENING_STOCK transaction if quantity > 0
        if (item.quantity > 0) {
          await prisma.stockTransaction.create({
            data: {
              productId: item.productId,
              transactionType: 'IN',
              quantity: item.quantity,
              referenceType: 'OPENING_STOCK',
              date: new Date('2026-04-01T00:00:00Z'),
              notes: 'Opening Stock',
            },
          });
        }

        // Recalculate todaysStock
        const result = await prisma.stockTransaction.aggregate({
          where: { productId: item.productId },
          _sum: { quantity: true },
        });

        const currentStock = result._sum.quantity || 0;
        await prisma.product.update({
          where: { id: item.productId },
          data: { todaysStock: currentStock },
        });

        this.eventsGateway.broadcastEntityUpdate('STOCK', item.productId);
      }
    });
  }

  async update(id: string, data: UpdateProductDto): Promise<Product> {
    // Check if product exists
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    // Validate price
    if (data.price !== undefined && data.price < 0) {
      throw new BadRequestException('Price must be greater than or equal to 0');
    }

    // Validate priority
    if (data.priority !== undefined && data.priority < 0) {
      throw new BadRequestException(
        'Priority must be greater than or equal to 0',
      );
    }

    // Validate arrays don't exceed limits
    if (data.images && data.images.length > 5) {
      throw new BadRequestException('Maximum 5 images allowed');
    }

    // Note: modelNumber is immutable and cannot be updated (excluded from UpdateProductDto)

    const { todaysStock, ...safeData } = data as any;

    const updated = await this.prisma.product.update({
      where: { id },
      data: safeData as Prisma.ProductUncheckedUpdateInput,
    });
    this.invalidateStatsCache();
    return updated;
  }

  async updateMedia(id: string, data: UpdateProductMediaDto): Promise<Product> {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const updated = await this.prisma.product.update({
      where: { id },
      data: data as Prisma.ProductUncheckedUpdateInput,
    });
    this.invalidateStatsCache();
    return updated;
  }

  async findQuotationsByProduct(productId: string) {
    return this.prisma.quotation.findMany({
      where: {
        items: {
          some: {
            productId,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        customer: true,
      },
    });
  }

  async findSalesOrdersByProduct(productId: string) {
    return this.prisma.salesOrder.findMany({
      where: {
        quotation: {
          items: {
            some: {
              productId,
            },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
      include: {
        quotation: {
          include: {
            customer: true,
          },
        },
      },
    });
  }

  async remove(id: string): Promise<Product> {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    // Soft delete: Rename modelNumber to free it up for reuse
    const removed = await this.prisma.product.update({
      where: { id },
      data: {
        deletedAt: new Date(),
        modelNumber: `${product.modelNumber}_DEL_${Date.now()}`,
      },
    });
    this.invalidateStatsCache();
    return removed;
  }

  async duplicate(id: string): Promise<Product> {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    // Get next srNo globally
    const lastProduct = await this.prisma.product.findFirst({
      orderBy: { srNo: 'desc' },
    });

    const srNo = (lastProduct?.srNo || 0) + 1;

    const {
      id: _,
      srNo: __,
      createdAt: ___,
      updatedAt: ____,
      deletedAt: _____,
      todaysStock: ______,
      ...productData
    } = product;

    // Model numbers are unique (soft-deleted and dormant rows included), so the
    // copy gets the first free "<model>_COPY", "<model>_COPY_2", ... name.
    const modelNumber = await this.nextCopyModelNumber(product.modelNumber);

    const copy = await this.prisma.product.create({
      data: {
        ...productData,
        modelNumber,
        qrCode: null, // the original's QR encodes the original's model number
        name: `${product.name} (Copy)`,
        srNo,
        todaysStock: 0,
        stockByDate: product.stockByDate as any,
      },
    });

    try {
      const qrCodePath = await this.qrCodeService.generateProductQRCode(copy.id, modelNumber);
      return await this.prisma.product.update({ where: { id: copy.id }, data: { qrCode: qrCodePath } });
    } catch (error) {
      console.error('[ProductsService.duplicate] Failed to generate QR code:', error);
      return copy;
    }
  }

  /** First unused "<model>_COPY", "<model>_COPY_2", ... (checked against every row). */
  async nextCopyModelNumber(modelNumber: string): Promise<string> {
    const base = `${modelNumber}_COPY`;
    for (let n = 1; n < 1000; n++) {
      const candidate = n === 1 ? base : `${base}_${n}`;
      const taken = await this.prisma.product.findUnique({ where: { modelNumber: candidate }, select: { id: true } });
      if (!taken) return candidate;
    }
    throw new ConflictException(`Too many copies of ${modelNumber}; rename one first`);
  }

  async syncStockFromTransactions(productId: string): Promise<Product> {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    // Calculate current stock from transactions
    const result = await this.prisma.stockTransaction.aggregate({
      where: { productId },
      _sum: { quantity: true },
    });

    const currentStock = result._sum.quantity || 0;

    // Update product's todaysStock
    return this.prisma.product.update({
      where: { id: productId },
      data: { todaysStock: currentStock },
    });
  }

  async syncAllStocks(): Promise<void> {
    // Get all products
    const products = await this.prisma.product.findMany({
      where: {
        deletedAt: null,
      },
      select: {
        id: true,
      },
    });

    if (products.length === 0) return;

    // Calculate stock for all products in a single query using groupBy
    const stockAggregations = await this.prisma.stockTransaction.groupBy({
      by: ['productId'],
      where: {
        productId: { in: products.map((p) => p.id) },
      },
      _sum: {
        quantity: true,
      },
    });

    // Create a map of productId -> currentStock
    const stockMap = new Map<string, number>();
    stockAggregations.forEach((agg) => {
      stockMap.set(agg.productId, agg._sum.quantity || 0);
    });

    // Batch update all products in parallel
    await Promise.all(
      products.map((product) => {
        const currentStock = stockMap.get(product.id) || 0;
        return this.prisma.product.update({
          where: { id: product.id },
          data: { todaysStock: currentStock },
        });
      }),
    );
  }

  async findDeleted(): Promise<Product[]> {
    return this.prisma.product.findMany({
      where: {
        deletedAt: { not: null },
      },
      include: {
        category: {
          select: { id: true, name: true },
        },
      },
      orderBy: { deletedAt: 'desc' },
    });
  }

  async restore(id: string): Promise<Product> {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    if (!product.deletedAt) {
      throw new BadRequestException('Product is not deleted');
    }

    return this.prisma.product.update({
      where: { id },
      data: { deletedAt: null },
    });
  }

  async toggleDormant(id: string, isDormant: boolean): Promise<Product> {
    const product = await this.prisma.product.findUnique({
      where: { id },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    return this.prisma.product.update({
      where: { id },
      data: { isDormant },
    });
  }

  async regenerateAllQRs(): Promise<{ count: number; errors: number }> {
    const products = await this.prisma.product.findMany({
      where: { deletedAt: null },
      select: { id: true, modelNumber: true },
    });

    let count = 0;
    let errors = 0;

    for (const product of products) {
      if (product.modelNumber) {
        try {
          const qrCodePath = await this.qrCodeService.generateProductQRCode(
            product.id,
            product.modelNumber,
          );

          await this.prisma.product.update({
            where: { id: product.id },
            data: { qrCode: qrCodePath },
          });
          count++;
        } catch (error) {
          console.error(
            `Failed to regenerate QR for product ${product.id}:`,
            error,
          );
          errors++;
        }
      }
    }

    return { count, errors };
  }

  async clearAllOpeningStock(): Promise<void> {
    await this.prisma.stockTransaction.deleteMany({
      where: { referenceType: 'OPENING_STOCK' },
    });
    await this.syncAllStocks();
  }
}
