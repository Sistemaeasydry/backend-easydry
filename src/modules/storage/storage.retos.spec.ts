import { ConfigService } from '@nestjs/config';
import { describe, expect, it } from 'vitest';
import { StorageService } from './storage.service.js';

function crear() {
  const config: Record<string, string> = {
    AWS_REGION: 'us-east-1',
    AWS_S3_BUCKET_NAME: 'easydry-storage-test',
    AWS_ACCESS_KEY_ID: 'k',
    AWS_SECRET_ACCESS_KEY: 's',
  };
  return new StorageService({ get: (k: string) => config[k] ?? null } as unknown as ConfigService);
}

describe('archivos de retos en S3', () => {
  it('guarda la imagen en retos/<id>/imagenes y conserva su formato', async () => {
    const r = await crear().buildS3Key({ type: 'IMAGEN_RETO', retoId: 'abc-123', fileName: 'Premio.GIF' });
    expect(r.key).toMatch(/^retos\/abc-123\/imagenes\/\d+_imagen_reto_[0-9a-f]{8}\.gif$/);
    expect(r.contentType).toBe('image/gif');
  });

  it('guarda el video en retos/<id>/videos y acepta formatos como webm o mov', async () => {
    const webm = await crear().buildS3Key({ type: 'VIDEO_RETO', retoId: 'abc-123', fileName: 'a.webm' });
    expect(webm.key).toMatch(/^retos\/abc-123\/videos\/.+\.webm$/);
    expect(webm.contentType).toBe('video/webm');
    const mov = await crear().buildS3Key({ type: 'VIDEO_RETO', retoId: 'abc-123', fileName: 'a.mov' });
    expect(mov.contentType).toBe('video/quicktime');
  });

  it('sin id del reto usa la carpeta «borrador» y un formato desconocido cae a jpg/mp4', async () => {
    const img = await crear().buildS3Key({ type: 'IMAGEN_RETO', fileName: 'x.xyz' });
    expect(img.key).toMatch(/^retos\/borrador\/imagenes\/.+\.jpg$/);
    const vid = await crear().buildS3Key({ type: 'VIDEO_RETO' });
    expect(vid.key).toMatch(/^retos\/borrador\/videos\/.+\.mp4$/);
  });
});
