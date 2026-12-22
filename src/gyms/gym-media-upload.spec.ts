import { BadRequestException } from '@nestjs/common';
import { GymsService } from './gyms.service';

function setup() {
  const created: any[] = [];
  const deleted: string[] = [];
  const prisma: any = {
    gym: { findUnique: async () => ({ id: 'g1' }) },
    gymMedia: {
      create: async ({ data }: any) => { created.push(data); return { id: 'm1', ...data }; },
      findUnique: async () => ({ id: 'm1', gymId: 'g1', url: 'https://cdn/gyms/g1/1-a.webp' }),
      delete: async () => ({}),
    },
  };
  const files: any = {
    saveFile: jest.fn(async (_f: any, folder: string) => ({ url: `https://cdn/${folder}/1-photo.webp` })),
    saveVideo: jest.fn(async (_f: any, folder: string) => ({ url: `https://cdn/${folder}/1-clip.mp4` })),
    deleteFile: jest.fn(async (u: string) => { deleted.push(u); }),
  };
  const svc = new GymsService(prisma, files, null as any, null as any);
  return { svc, files, created, deleted };
}
const file = (mimetype: string) => ({ buffer: Buffer.from('x'), size: 1, mimetype, originalname: 'a' }) as any;

describe('GymsService gym media', () => {
  it('stores images in S3 and saves the real URL (not "/undefined")', async () => {
    const { svc, files, created } = setup();
    const m = await svc.uploadGymMedia('g1', file('image/jpeg'), 'IMAGE');
    expect(files.saveFile).toHaveBeenCalledWith(expect.anything(), 'gyms/g1');
    expect(m.url).toBe('https://cdn/gyms/g1/1-photo.webp');
    expect(created[0]).toMatchObject({ gymId: 'g1', mediaType: 'IMAGE' });
  });

  it('stores videos as-is', async () => {
    const { svc, files } = setup();
    const m = await svc.uploadGymMedia('g1', file('video/mp4'), 'VIDEO');
    expect(files.saveVideo).toHaveBeenCalled();
    expect(m.mediaType).toBe('VIDEO');
  });

  it('rejects other files and mismatched types', async () => {
    const { svc } = setup();
    await expect(svc.uploadGymMedia('g1', file('application/pdf'), 'IMAGE')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.uploadGymMedia('g1', file('video/mp4'), 'IMAGE')).rejects.toBeInstanceOf(BadRequestException);
    await expect(svc.uploadGymMedia('g1', { buffer: Buffer.alloc(0) } as any, 'IMAGE')).rejects.toBeInstanceOf(BadRequestException);
  });

  it('deleting media also deletes the file and its thumbnail', async () => {
    const { svc, deleted } = setup();
    await svc.deleteGymMedia('g1', 'm1');
    expect(deleted).toEqual(['https://cdn/gyms/g1/1-a.webp', 'https://cdn/gyms/g1/1-a_thumb.webp']);
  });
});
