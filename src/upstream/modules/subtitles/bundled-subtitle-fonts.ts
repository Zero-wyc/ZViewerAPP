export const MAOKEN_ZHUYUAN = {
  family: 'MaokenZhuyuanTi',
  label: '猫啃珠圆体',
  file: 'MaokenZhuyuanTi-Regular.woff2',
}

export function isMaokenZhuyuan(family?: string | null): boolean {
  return family?.toLowerCase() === MAOKEN_ZHUYUAN.family.toLowerCase() ||
    family === MAOKEN_ZHUYUAN.label
}
