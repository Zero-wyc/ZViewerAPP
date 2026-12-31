/** 界面总开关：默认新界面，以 VITE_ZVIEWER_UI=classic 构建时回到旧界面。全部页面换完后删除。 */
export const MIUIX_UI = import.meta.env.VITE_ZVIEWER_UI !== 'classic'
