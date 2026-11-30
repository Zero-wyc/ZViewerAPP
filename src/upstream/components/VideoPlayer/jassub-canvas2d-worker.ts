/**
 * jassub worker 入口（移动端）：加载 jassub 自带 worker，并强制 Canvas2D 渲染器。
 *
 * 原因见 jassub-renderer-policy.ts。静态 import 先执行 jassub worker（只注册
 * 消息监听），随后同步打补丁；渲染器要等主线程发来构造消息才创建，
 * 所以补丁一定先于渲染器选择生效。
 */
import 'jassub/dist/worker/worker.js'
import { forceCanvas2dRenderer } from './jassub-renderer-policy.ts'

forceCanvas2dRenderer(OffscreenCanvas.prototype)
