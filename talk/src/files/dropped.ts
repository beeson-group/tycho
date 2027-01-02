export type Dropped = { files: File[]; folders: FileSystemDirectoryEntry[] };

export const draggedTypes = (data: DataTransfer): string[] => [...data.items].filter((i) => i.kind === 'file').map((i) => i.type);

export function droppedOf(data: DataTransfer): Dropped {
  const out: Dropped = { files: [], folders: [] };
  for (const item of data.items) {
    if (item.kind !== 'file') continue;
    const entry = item.webkitGetAsEntry();
    const file = item.getAsFile();
    if (entry?.isDirectory) out.folders.push(entry as FileSystemDirectoryEntry);
    else if (file) out.files.push(file);
  }
  return out;
}

export async function contentOf(folder: FileSystemDirectoryEntry): Promise<Dropped> {
  const out: Dropped = { files: [], folders: [] };
  const reader = folder.createReader();
  for (;;) {
    const entries = await new Promise<FileSystemEntry[]>((done, fail) => reader.readEntries(done, fail));
    if (!entries.length) return out;
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory) out.folders.push(entry as FileSystemDirectoryEntry);
      else out.files.push(await new Promise<File>((done, fail) => (entry as FileSystemFileEntry).file(done, fail)));
    }
  }
}
