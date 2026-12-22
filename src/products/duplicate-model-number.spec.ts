import { ProductsService } from './products.service';

describe('ProductsService.nextCopyModelNumber', () => {
  const svc = (taken: string[]) =>
    new ProductsService(
      { product: { findUnique: async ({ where }: any) => (taken.includes(where.modelNumber) ? { id: 'x' } : null) } } as any,
      {} as any,
      {} as any,
    );

  it('uses <model>_COPY when free', async () => {
    expect(await svc([]).nextCopyModelNumber('8965')).toBe('8965_COPY');
  });
  it('counts up past taken copies', async () => {
    expect(await svc(['8965_COPY', '8965_COPY_2']).nextCopyModelNumber('8965')).toBe('8965_COPY_3');
  });
});
