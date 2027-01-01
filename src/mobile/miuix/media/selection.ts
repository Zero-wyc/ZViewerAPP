export interface FileItem { name: string; path: string; type: 'file' | 'directory'; size?: number }

/** 勾选状态：换目录不清空，可以跨目录选。 */
export const toggled = (selected: ReadonlyMap<string, FileItem>, entry: FileItem) => {
  const next = new Map(selected)
  if (!next.delete(entry.path)) next.set(entry.path, entry)
  return next
}
export const toggledAll = (selected: ReadonlyMap<string, FileItem>, files: FileItem[]) => {
  const next = new Map(selected), all = files.every(entry => next.has(entry.path))
  for (const entry of files) if (all) next.delete(entry.path); else next.set(entry.path, entry)
  return next
}
