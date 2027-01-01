export default {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  // 等宽、衬线等通用字体族在手机上都会落到系统字体，统一用界面字体
  theme: { fontFamily: { sans: ['var(--zv-font-family)'], serif: ['var(--zv-font-family)'], mono: ['var(--zv-font-family)'] }, extend: {} },
  plugins: [],
}
