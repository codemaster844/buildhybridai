import { canShareFile, download, shareFile } from './frame';

export const JSON_TYPE = 'application/json';

/** A file for another device: the share sheet (AirDrop, Quick Share) where there is one, else a download. */
export async function sendFile(text: string, name: string): Promise<'shared' | 'saved' | 'cancelled'> {
  if (canShareFile(name, JSON_TYPE)) {
    const r = await shareFile(text, name, JSON_TYPE);
    if (r !== 'failed') return r;
  }
  download(text, name, JSON_TYPE);
  return 'saved';
}
