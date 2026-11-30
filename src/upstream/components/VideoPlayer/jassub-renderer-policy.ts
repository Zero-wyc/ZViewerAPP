/**
 * 移动端 libass 渲染器策略：jassub worker 只用 Canvas2D 渲染器。
 *
 * jassub 2.5 在 worker 里按 WebGL2 → WebGL1 → Canvas2D 的顺序挑渲染器。
 * 真机/模拟器验收（Android WebView 109）发现 WebGL2 渲染器能正常上传纹理、
 * 发起绘制且没有任何 GL 错误，但画面始终是空的；同一帧换成 Canvas2D 渲染器
 * 中英文与矢量图形都正确，逐帧耗时也不更高（约 16ms 对 19ms）。
 *
 * 更糟的是空白不会被发现：libass 初始化成功后 SubtitleLayer 会撤掉兼容层，
 * 用户看到的是「字幕整个消失」。国内大量机型的 WebView 不随商店更新，
 * 所以移动端统一拒绝 worker 里的 WebGL 上下文，让 jassub 走它自带的
 * Canvas2D 兜底渲染器。桌面网页端（上游）不受影响。
 */
type GetContext = (this: OffscreenCanvas, type: string, options?: unknown) => unknown

/** 拒绝 WebGL / WebGL2 上下文；其它类型（2d、bitmaprenderer）原样放行。只打一次补丁。 */
export function forceCanvas2dRenderer(target: { getContext: unknown }): void {
  const marker = '__zviewerCanvas2dOnly'
  const current = target.getContext as GetContext & { [marker]?: true }
  if (current[marker]) return
  const patched = function (this: OffscreenCanvas, type: string, options?: unknown) {
    if (type === 'webgl2' || type === 'webgl' || type === 'experimental-webgl') return null
    return current.call(this, type, options)
  } as GetContext & { [marker]?: true }
  patched[marker] = true
  target.getContext = patched
}
