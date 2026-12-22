import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { PrismaService } from '../common/prisma.service';
import { UpdateDocumentDto, VerifyDocumentDto } from './dto/document.dto';
import { GymDocumentType } from '@prisma/client';
import { FilesService } from '../files/files.service';

import { CreateGymDto } from './dto/create-gym.dto';
import { UpdateGymDto } from './dto/update-gym.dto';
import { CreateInaugurationCommitmentDto } from './dto/create-inauguration-commitment.dto';
import { generateGymCode } from '../common/utils/gym-code.util';

import { EventsGateway } from '../events/events.gateway';
import { TextractService } from '../textract/textract.service';
import { DocumentParserService } from '../textract/document-parser.service';

@Injectable()
export class GymsService {
  constructor(
    private prisma: PrismaService,
    private filesService: FilesService,
    private eventsGateway: EventsGateway,
    private textractService: TextractService,
    private documentParserService: DocumentParserService,
  ) {}

  private async generateLocationQR(locationLink: string): Promise<string> {
    try {
      const qrCodeAPI = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=${encodeURIComponent(locationLink)}`;
      return qrCodeAPI;
    } catch (error) {
      console.error('Error generating QR code:', error);
      return locationLink;
    }
  }

  async findAll(filters?: {
    search?: string;
    stateCode?: string;
    city?: string;
    page?: number;
    limit?: number;
  }): Promise<{ data: any[]; total: number }> {
    const page = filters?.page ?? 0;
    const limit = filters?.limit ?? 50;
    const skip = page * limit;

    // Build where clause
    const where: any = {};

    if (filters?.search) {
      where.OR = [
        { gymCode: { contains: filters.search, mode: 'insensitive' } },
        { gymName: { contains: filters.search, mode: 'insensitive' } },
        { city: { contains: filters.search, mode: 'insensitive' } },
        { branchTitle: { contains: filters.search, mode: 'insensitive' } },
      ];
    }

    if (filters?.stateCode) {
      where.stateCode = filters.stateCode;
    }

    if (filters?.city) {
      where.city = { contains: filters.city, mode: 'insensitive' };
    }

    // Execute query
    const [gyms, total] = await Promise.all([
      this.prisma.gym.findMany({
        where,
        skip,
        take: limit,
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          gymCode: true,
          gymName: true,
          city: true,
          stateCode: true,
          branchCode: true,
          branchTitle: true,
        },
      }),
      this.prisma.gym.count({ where }),
    ]);

    return { data: gyms, total };
  }

  async findOne(id: string): Promise<any> {
    const gym = await this.prisma.gym.findUnique({
      where: { id },
      include: {
        clients: {
          include: {
            client: true,
          },
        },
        technicians: true,
        documents: true,
        managers: {
          include: {
            manager: true,
          },
        },
        trainers: {
          include: {
            trainer: true,
          },
        },
        media: true,
        inaugurations: {
          orderBy: { committedOn: 'desc' },
        },
      },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${id} not found`);
    }

    return gym;
  }

  async create(data: CreateGymDto): Promise<any> {
    // Generate gym code
    const gymCode = generateGymCode({
      installationDate: data.installationDate,
      stateCode: data.stateCode,
      city: data.city,
      gymName: data.gymName,
      branchCode: data.branchCode,
      branchTitle: data.branchTitle,
      salesInitial: data.salesInitial,
    });

    // Check if gym code already exists
    const existing = await this.prisma.gym.findUnique({
      where: { gymCode },
    });

    if (existing) {
      throw new ConflictException(`Gym with code ${gymCode} already exists`);
    }

    // Generate location QR if location link provided
    let locationQR: string | undefined;
    if (data.locationLink) {
      locationQR = await this.generateLocationQR(data.locationLink);
    }

    // Create gym
    const createdGym = await this.prisma.gym.create({
      data: {
        gymCode,
        installationDate: data.installationDate
          ? new Date(data.installationDate)
          : undefined,
        stateCode: data.stateCode ? data.stateCode.toUpperCase() : null,
        city: data.city ? data.city.toUpperCase() : null,
        gymName: data.gymName ? data.gymName.toUpperCase() : data.gymName,
        branchCode: data.branchCode || null,
        branchTitle: data.branchTitle ? data.branchTitle.toUpperCase() : null,
        salesInitial: data.salesInitial
          ? data.salesInitial.toUpperCase()
          : null,
        callSign: data.callSign ? data.callSign.toUpperCase() : null,
        instagramLink: data.instagramLink || null,
        locationLink: data.locationLink || null,
        locationQR: locationQR || null,
      } as any,
    });

    this.eventsGateway.broadcastEntityUpdate('GYM', createdGym.id);
    return createdGym;
  }

  async update(id: string, data: UpdateGymDto): Promise<any> {
    // Verify gym exists
    const gym = await this.prisma.gym.findUnique({
      where: { id },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${id} not found`);
    }

    // Generate new location QR if location link changed
    let locationQR: string | undefined;
    if (data.locationLink && data.locationLink !== gym.locationLink) {
      locationQR = await this.generateLocationQR(data.locationLink);
    }

    // Regenerate gym code using merged data (existing + updated fields)
    const mergedInstallationDate =
      data.installationDate !== undefined
        ? data.installationDate
        : gym.installationDate
          ? gym.installationDate.toISOString().split('T')[0]
          : undefined;
    const mergedStateCode =
      (data.stateCode !== undefined ? data.stateCode : gym.stateCode) ??
      undefined;
    const mergedCity =
      (data.city !== undefined ? data.city : gym.city) ?? undefined;
    const mergedGymName =
      (data.gymName !== undefined ? data.gymName : gym.gymName) ?? undefined;
    const mergedBranchCode =
      (data.branchCode !== undefined ? data.branchCode : gym.branchCode) ??
      undefined;
    const mergedBranchTitle =
      (data.branchTitle !== undefined ? data.branchTitle : gym.branchTitle) ??
      undefined;
    const mergedSalesInitial =
      (data.salesInitial !== undefined
        ? data.salesInitial
        : gym.salesInitial) ?? undefined;

    const newGymCode = generateGymCode({
      installationDate: mergedInstallationDate,
      stateCode: mergedStateCode,
      city: mergedCity,
      gymName: mergedGymName,
      branchCode: mergedBranchCode,
      branchTitle: mergedBranchTitle,
      salesInitial: mergedSalesInitial,
    });

    // Update gym
    const updated = await this.prisma.gym.update({
      where: { id },
      data: {
        gymCode: newGymCode,
        installationDate: data.installationDate
          ? new Date(data.installationDate)
          : undefined,
        stateCode: data.stateCode
          ? data.stateCode.toUpperCase()
          : data.stateCode,
        city: data.city ? data.city.toUpperCase() : data.city,
        gymName: data.gymName ? data.gymName.toUpperCase() : data.gymName,
        branchCode: data.branchCode,
        branchTitle: data.branchTitle
          ? data.branchTitle.toUpperCase()
          : data.branchTitle,
        salesInitial: data.salesInitial
          ? data.salesInitial.toUpperCase()
          : data.salesInitial,
        callSign: data.callSign ? data.callSign.toUpperCase() : data.callSign,
        instagramLink: data.instagramLink,
        locationLink: data.locationLink,
        locationQR: locationQR !== undefined ? locationQR : undefined,
      } as any,
    });

    this.eventsGateway.broadcastEntityUpdate('GYM', id);
    return updated;
  }

  async remove(id: string): Promise<any> {
    // Verify gym exists
    const gym = await this.prisma.gym.findUnique({
      where: { id },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${id} not found`);
    }

    // Delete gym (cascade will handle relationships)
    await this.prisma.gym.delete({
      where: { id },
    });

    this.eventsGateway.broadcastEntityUpdate('GYM', id);
    return { message: 'Gym deleted successfully' };
  }

  async getInaugurationHistory(gymId: string): Promise<any[]> {
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
      include: {
        inaugurations: {
          orderBy: { committedOn: 'desc' },
        },
      },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    return gym.inaugurations;
  }

  async addInaugurationCommitment(
    gymId: string,
    data: CreateInaugurationCommitmentDto & {
      source?: 'SYSTEM' | 'USER';
      createdBy?: string;
    },
  ): Promise<any> {
    // Verify gym exists
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    // Create inauguration commitment
    const commitment = await this.prisma.inaugurationCommitment.create({
      data: {
        gymId,
        committedFor: new Date(data.committedFor),
        source: data.source || 'USER',
        note: data.note,
        createdBy: data.createdBy,
      },
    });

    return commitment;
  }

  async linkClient(gymId: string, clientId: string): Promise<any> {
    // Verify gym exists
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    // Verify client exists
    const client = await this.prisma.client.findUnique({
      where: { id: clientId },
    });

    if (!client) {
      throw new NotFoundException(`Client with ID ${clientId} not found`);
    }

    // Check if already linked
    const existing = await this.prisma.clientGym.findUnique({
      where: {
        clientId_gymId: {
          clientId,
          gymId,
        },
      },
    });

    if (existing) {
      throw new ConflictException('Gym and Client are already linked');
    }

    // Create link
    const link = await this.prisma.clientGym.create({
      data: {
        clientId,
        gymId,
      },
      include: {
        client: true,
      },
    });

    return link;
  }

  async unlinkClient(gymId: string, clientId: string): Promise<void> {
    // Verify link exists
    const link = await this.prisma.clientGym.findUnique({
      where: {
        clientId_gymId: {
          clientId,
          gymId,
        },
      },
    });

    if (!link) {
      throw new NotFoundException('Gym-Client link not found');
    }

    // Delete link
    await this.prisma.clientGym.delete({
      where: {
        clientId_gymId: {
          clientId,
          gymId,
        },
      },
    });
  }

  async getGymClients(gymId: string): Promise<any[]> {
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
      include: {
        clients: {
          include: {
            client: true,
          },
        },
      },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    return gym.clients;
  }

  async linkTechnician(gymId: string, technicianId: string): Promise<any> {
    // Verify gym exists
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    // Check if already linked
    const existing = await this.prisma.gymTechnician.findUnique({
      where: {
        gymId_technicianId: {
          gymId,
          technicianId,
        },
      },
    });

    if (existing) {
      throw new ConflictException('Gym and Technician are already linked');
    }

    // Create link
    const link = await this.prisma.gymTechnician.create({
      data: {
        gymId,
        technicianId,
      },
    });

    return link;
  }

  async unlinkTechnician(gymId: string, technicianId: string): Promise<void> {
    // Verify link exists
    const link = await this.prisma.gymTechnician.findUnique({
      where: {
        gymId_technicianId: {
          gymId,
          technicianId,
        },
      },
    });

    if (!link) {
      throw new NotFoundException('Gym-Technician link not found');
    }

    // Delete link
    await this.prisma.gymTechnician.delete({
      where: {
        gymId_technicianId: {
          gymId,
          technicianId,
        },
      },
    });
  }

  async getGymTechnicians(gymId: string): Promise<any[]> {
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
      include: {
        technicians: true,
        documents: true,
      },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    return gym.technicians;
  }

  async linkManager(gymId: string, managerId: string): Promise<any> {
    const gym = await this.prisma.gym.findUnique({ where: { id: gymId } });
    if (!gym) throw new NotFoundException(`Gym with ID ${gymId} not found`);

    const manager = await this.prisma.manager.findUnique({ where: { id: managerId } });
    if (!manager) throw new NotFoundException(`Manager with ID ${managerId} not found`);

    const existing = await this.prisma.gymManager.findUnique({
      where: { gymId_managerId: { gymId, managerId } },
    });

    if (existing) throw new ConflictException('Gym and Manager are already linked');

    return await this.prisma.gymManager.create({
      data: { gymId, managerId },
      include: { manager: true },
    });
  }

  async unlinkManager(gymId: string, managerId: string): Promise<void> {
    const link = await this.prisma.gymManager.findUnique({
      where: { gymId_managerId: { gymId, managerId } },
    });
    if (!link) throw new NotFoundException('Gym-Manager link not found');

    await this.prisma.gymManager.delete({
      where: { gymId_managerId: { gymId, managerId } },
    });
  }

  async getGymManagers(gymId: string): Promise<any[]> {
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
      include: { managers: { include: { manager: true } } },
    });
    if (!gym) throw new NotFoundException(`Gym with ID ${gymId} not found`);
    return gym.managers;
  }

  async linkTrainer(gymId: string, trainerId: string): Promise<any> {
    const gym = await this.prisma.gym.findUnique({ where: { id: gymId } });
    if (!gym) throw new NotFoundException(`Gym with ID ${gymId} not found`);

    const trainer = await this.prisma.trainer.findUnique({ where: { id: trainerId } });
    if (!trainer) throw new NotFoundException(`Trainer with ID ${trainerId} not found`);

    const existing = await this.prisma.gymTrainer.findUnique({
      where: { gymId_trainerId: { gymId, trainerId } },
    });

    if (existing) throw new ConflictException('Gym and Trainer are already linked');

    return await this.prisma.gymTrainer.create({
      data: { gymId, trainerId },
      include: { trainer: true },
    });
  }

  async unlinkTrainer(gymId: string, trainerId: string): Promise<void> {
    const link = await this.prisma.gymTrainer.findUnique({
      where: { gymId_trainerId: { gymId, trainerId } },
    });
    if (!link) throw new NotFoundException('Gym-Trainer link not found');

    await this.prisma.gymTrainer.delete({
      where: { gymId_trainerId: { gymId, trainerId } },
    });
  }

  async getGymTrainers(gymId: string): Promise<any[]> {
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
      include: { trainers: { include: { trainer: true } } },
    });
    if (!gym) throw new NotFoundException(`Gym with ID ${gymId} not found`);
    return gym.trainers;
  }

  async uploadGymMedia(
    gymId: string,
    file: Express.Multer.File,
    mediaType: 'IMAGE' | 'VIDEO',
  ): Promise<any> {
    // Verify gym exists
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    if (!file?.buffer?.length) {
      throw new BadRequestException('No file uploaded');
    }
    const kind = file.mimetype?.startsWith('image/') ? 'IMAGE' : file.mimetype?.startsWith('video/') ? 'VIDEO' : null;
    if (!kind) {
      throw new BadRequestException('Only image or video files can be uploaded');
    }
    if (mediaType && mediaType !== kind) {
      throw new BadRequestException(`File is ${kind === 'IMAGE' ? 'an image' : 'a video'} but was sent as ${mediaType}`);
    }

    // Store the file in S3 (images resized to WebP like product photos).
    // Previously the upload was discarded and a fake "/uploads/.../undefined" URL saved.
    const folder = `gyms/${gymId}`;
    const url =
      kind === 'IMAGE'
        ? (await this.filesService.saveFile(file, folder)).url
        : (await this.filesService.saveVideo(file, folder)).url;
    mediaType = kind;

    // Create media record
    const media = await this.prisma.gymMedia.create({
      data: {
        gymId,
        mediaType,
        url,
        uploadedBy: undefined, // TODO: Get from auth context
      },
    });

    return media;
  }

  async deleteGymMedia(gymId: string, mediaId: string): Promise<void> {
    // Verify media exists and belongs to gym
    const media = await this.prisma.gymMedia.findUnique({
      where: { id: mediaId },
    });

    if (!media || media.gymId !== gymId) {
      throw new NotFoundException('Gym media not found');
    }

    // Delete media record
    await this.prisma.gymMedia.delete({
      where: { id: mediaId },
    });

    // Delete the stored file too (only real S3/CDN URLs; old broken records have none).
    if (/^https?:\/\//.test(media.url)) {
      await this.filesService.deleteFile(media.url);
      const thumb = media.url.replace(/\.webp$/, '_thumb.webp');
      if (thumb !== media.url) await this.filesService.deleteFile(thumb);
    }
  }

  /**
   * What the gym table shows per row, for many gyms in one query: media count,
   * a thumbnail (first image, else newest media) and the latest committed
   * inauguration date. Replaces two requests per gym.
   */
  async getTableSummaries(ids: string[]): Promise<
    Array<{ gymId: string; mediaCount: number; thumbnailUrl: string | null; latestCommittedFor: Date | null }>
  > {
    const unique = Array.from(new Set(ids)).slice(0, 1000);
    if (!unique.length) return [];
    const gyms = await this.prisma.gym.findMany({
      where: { id: { in: unique } },
      select: {
        id: true,
        media: { select: { url: true, mediaType: true }, orderBy: { uploadedAt: 'desc' } },
        inaugurations: { select: { committedFor: true } },
      },
    });
    return gyms.map((g) => {
      const firstImage = g.media.find((m) => m.mediaType === 'IMAGE');
      const latest = g.inaugurations.reduce<Date | null>(
        (max, i) => (i.committedFor && (!max || i.committedFor > max) ? i.committedFor : max),
        null,
      );
      return {
        gymId: g.id,
        mediaCount: g.media.length,
        thumbnailUrl: firstImage?.url ?? g.media[0]?.url ?? null,
        latestCommittedFor: latest,
      };
    });
  }

  async getGymMedia(gymId: string): Promise<any[]> {
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
      include: {
        media: {
          orderBy: { uploadedAt: 'desc' },
        },
      },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    return gym.media;
  }

  async getGymSummary(gymId: string): Promise<any> {
    const gym = await this.prisma.gym.findUnique({
      where: { id: gymId },
      include: {
        clients: true,
        technicians: true,
        documents: true,
        managers: true,
        trainers: true,
        media: true,
        inaugurations: true,
      },
    });

    if (!gym) {
      throw new NotFoundException(`Gym with ID ${gymId} not found`);
    }

    // TODO: Add quotations and orders count when those relationships are added
    return {
      hasClient: gym.clients.length > 0,
      technicianCount: gym.technicians.length,
      managerCount: gym.managers.length,
      trainerCount: gym.trainers.length,
      mediaCount: gym.media.length,
      inaugurationCount: gym.inaugurations.length,
      quoteCount: 0, // TODO: Implement
      orderCount: 0, // TODO: Implement
    };
  }

  async getDocuments(gymId: string) {
    return this.prisma.gymDocument.findMany({
      where: { gymId },
    });
  }

  async upsertDocument(gymId: string, type: GymDocumentType, dto: UpdateDocumentDto) {
    const existing = await this.prisma.gymDocument.findFirst({
      where: { gymId, documentType: type },
    });
    
    if (existing) {
      let imageUrls = existing.imageUrls;
      if (dto.imageUrls) {
         imageUrls = [...new Set([...imageUrls, ...dto.imageUrls])];
      }
      return this.prisma.gymDocument.update({
        where: { id: existing.id },
        data: {
          documentNumber: dto.documentNumber !== undefined ? dto.documentNumber : existing.documentNumber,
          fieldData: dto.fieldData !== undefined ? (dto.fieldData as any) : existing.fieldData,
          pdfUrl: dto.pdfUrl !== undefined ? dto.pdfUrl : existing.pdfUrl,
          imageUrls,
          verificationStatus: (dto.pdfUrl || (dto.imageUrls && dto.imageUrls.length > 0)) && existing.verificationStatus === 'NOT_UPLOADED' ? 'UNVERIFIED' : existing.verificationStatus,
        },
      });
    } else {
      return this.prisma.gymDocument.create({
        data: {
          gymId,
          documentType: type,
          documentNumber: dto.documentNumber,
          fieldData: dto.fieldData || {},
          pdfUrl: dto.pdfUrl,
          imageUrls: dto.imageUrls || [],
          verificationStatus: (dto.pdfUrl || (dto.imageUrls && dto.imageUrls.length > 0)) ? 'UNVERIFIED' : 'NOT_UPLOADED',
        },
      });
    }
  }

  async parseDocumentFile(gymId: string, type: GymDocumentType, file: Express.Multer.File) {
    const subfolder = `gyms/${gymId}/documents/${type}/temp`;
    const result = await this.filesService.saveFile(file, subfolder);
    
    let extractedFields = {};
    try {
      const bucketName = process.env.AWS_S3_BUCKET || 'probodyline-uploads';
      let blocks: any[] = [];
      if (file.mimetype === 'application/pdf') {
         blocks = await this.textractService.analyzeDocument(bucketName, result.key, undefined, file.mimetype);
      } else {
         blocks = await this.textractService.analyzeDocument(bucketName, result.mainKey, file.buffer, file.mimetype);
      }
      const rawText = this.textractService.extractRawText(blocks);
      const kvPairs = this.textractService.extractKeyValuePairs(blocks);
      extractedFields = await this.documentParserService.parseDocument(type, rawText, kvPairs);
    } catch (ocrError: any) {
      console.warn('OCR failed for document:', ocrError.message);
    }

    return {
      fileUrl: result.url,
      extractedFields
    };
  }

  async uploadDocumentFile(gymId: string, type: GymDocumentType, file: Express.Multer.File) {
    let existing = await this.prisma.gymDocument.findFirst({
      where: { gymId, documentType: type },
    });
    
    if (!existing) {
      existing = await this.prisma.gymDocument.create({
        data: {
          gymId,
          documentType: type,
        },
      });
    }
    
    const subfolder = `gyms/${gymId}/documents/${type}`;
    const result = await this.filesService.saveFile(file, subfolder);
    
    let extractedFields = {};
    try {
      const bucketName = process.env.AWS_S3_BUCKET || 'probodyline-uploads';
      let blocks: any[] = [];
      if (file.mimetype === 'application/pdf') {
         blocks = await this.textractService.analyzeDocument(bucketName, result.key, undefined, file.mimetype);
      } else {
         blocks = await this.textractService.analyzeDocument(bucketName, result.mainKey, file.buffer, file.mimetype);
      }
      const rawText = this.textractService.extractRawText(blocks);
      const kvPairs = this.textractService.extractKeyValuePairs(blocks);
      extractedFields = await this.documentParserService.parseDocument(type, rawText, kvPairs);
    } catch (ocrError: any) {
      console.warn('OCR failed for document:', ocrError.message);
    }

    let updatedDoc;
    if (file.mimetype === 'application/pdf') {
      updatedDoc = await this.prisma.gymDocument.update({
        where: { id: existing.id },
        data: {
          pdfUrl: result.url,
          verificationStatus: existing.verificationStatus === 'NOT_UPLOADED' ? 'UNVERIFIED' : existing.verificationStatus,
        },
      });
    } else {
      const imageUrls = [...existing.imageUrls, result.url];
      updatedDoc = await this.prisma.gymDocument.update({
        where: { id: existing.id },
        data: {
          imageUrls,
          verificationStatus: existing.verificationStatus === 'NOT_UPLOADED' ? 'UNVERIFIED' : existing.verificationStatus,
        },
      });
    }

    return {
      ...updatedDoc,
      fileUrl: result.url,
      extractedFields
    };
  }

  async deleteDocumentFile(gymId: string, type: GymDocumentType, index: number) {
    const existing = await this.prisma.gymDocument.findFirst({
      where: { gymId, documentType: type },
    });
    
    if (!existing) {
      throw new NotFoundException('Document not found');
    }
    
    // if index is -1, it's pdf, otherwise it's index in imageUrls
    if (index === -1) {
      if (existing.pdfUrl) {
        await this.filesService.deleteFile(existing.pdfUrl);
      }
      return this.prisma.gymDocument.update({
        where: { id: existing.id },
        data: { pdfUrl: null },
      });
    } else {
      if (existing.imageUrls && existing.imageUrls[index]) {
        await this.filesService.deleteFile(existing.imageUrls[index]);
        const newImageUrls = [...existing.imageUrls];
        newImageUrls.splice(index, 1);
        return this.prisma.gymDocument.update({
          where: { id: existing.id },
          data: { imageUrls: newImageUrls },
        });
      }
    }
    return existing;
  }

  async verifyDocument(gymId: string, type: GymDocumentType, dto: VerifyDocumentDto) {
    const existing = await this.prisma.gymDocument.findFirst({
      where: { gymId, documentType: type },
    });
    
    if (!existing) {
      throw new NotFoundException('Document not found');
    }
    
    return this.prisma.gymDocument.update({
      where: { id: existing.id },
      data: {
        verificationStatus: 'VERIFIED',
        verifiedBy: dto.verifiedBy,
        verifiedAt: new Date(),
      },
    });
  }

}
