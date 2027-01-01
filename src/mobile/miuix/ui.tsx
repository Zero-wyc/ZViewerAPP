import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ButtonHTMLAttributes, CSSProperties, HTMLAttributes, InputHTMLAttributes, ReactNode } from 'react'
import { ICONS, ICON_VIEWBOX, type IconName } from './icons'
import { Popup, type PopupItem } from './layers'

const cx = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(' ')

export function Icon({ name, className }: { name: IconName; className?: string }) {
  return <svg className={cx('mx-ic', className)} viewBox={ICON_VIEWBOX} aria-hidden="true"><path d={ICONS[name]} /></svg>
}

export function Spinner() {
  return <i className="mx-spin" aria-hidden="true" />
}

export function IconBtn({ icon, label, spinning, className, ...rest }: {
  icon: IconName; label: string; spinning?: boolean
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>) {
  return <button type="button" className={cx('mx-iconbtn', className)} aria-label={label} title={label} {...rest}>
    {spinning ? <Spinner /> : <Icon name={icon} />}
  </button>
}

export function Btn({ primary, danger, busy, children, className, type = 'button', ...rest }: {
  primary?: boolean; danger?: boolean; busy?: boolean
} & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={cx('mx-btn', primary && 'is-primary', danger && 'is-danger', className)} {...rest}>
    {busy && <Spinner />}{children}
  </button>
}

export function PillBtn({ primary, className, ...rest }: { primary?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={cx('mx-pillbtn', primary && 'is-primary', className)} {...rest} />
}

export function Card({ children, className, ...rest }: { children: ReactNode; className?: string } & HTMLAttributes<HTMLElement>) {
  return <section className={cx('mx-card', className)} {...rest}>{children}</section>
}

export function SmallTitle({ children }: { children: ReactNode }) {
  return <h2 className="mx-small">{children}</h2>
}

export function Note({ children, center, ...rest }: { children: ReactNode; center?: boolean; role?: string }) {
  return <p className="mx-note" style={center ? { textAlign: 'center' } : undefined} {...rest}>{children}</p>
}

export function RowMain({ title, sub }: { title: ReactNode; sub?: ReactNode }) {
  return <span className="mx-row-main"><span className="mx-row-t">{title}</span>{sub && <span className="mx-row-s">{sub}</span>}</span>
}

export interface RowProps {
  title: ReactNode
  sub?: ReactNode
  value?: ReactNode
  /** 行首元素，如状态图标、头像 */
  pre?: ReactNode
  /** 行尾的独立按钮。与 onClick 同时存在时，点击区分开 */
  end?: ReactNode
  arrow?: boolean
  primary?: boolean
  danger?: boolean
  disabled?: boolean
  className?: string
  role?: string
  onClick?: () => void
}

/** 设置行：左边标题，右边当前值。有 onClick 时整行是按钮。 */
export function Row({ title, sub, value, pre, end, arrow, primary, danger, disabled, className, role, onClick }: RowProps) {
  const flags = { 'data-primary': primary ? '' : undefined, 'data-danger': danger ? '' : undefined, 'data-off': disabled ? '1' : undefined }
  const tail = (value != null || arrow) && <span className="mx-row-v">{value != null && <span className="mx-ell">{value}</span>}{arrow && <Icon name="chevron_right" />}</span>
  if (!onClick) return <div className={cx('mx-row', className)} role={role} {...flags}>{pre}<RowMain title={title} sub={sub} />{tail}{end}</div>
  if (!end) return <button type="button" className={cx('mx-row', className)} disabled={disabled} onClick={onClick} {...flags}>{pre}<RowMain title={title} sub={sub} />{tail}</button>
  return <div className="mx-split"><button type="button" className={cx('mx-row', className)} disabled={disabled} onClick={onClick} {...flags}>{pre}<RowMain title={title} sub={sub} />{tail}</button>{end}</div>
}

export function SwitchRow({ title, sub, checked, disabled, onChange }: {
  title: ReactNode; sub?: ReactNode; checked: boolean; disabled?: boolean
  onChange: InputHTMLAttributes<HTMLInputElement>['onChange']
}) {
  return <label className="mx-row" data-tap={disabled ? undefined : ''} data-off={disabled ? '1' : undefined}>
    <RowMain title={title} sub={sub} />
    <input type="checkbox" role="switch" className="mx-check" checked={checked} disabled={disabled} onChange={onChange} />
    <i className="mx-switch" aria-hidden="true" />
  </label>
}

export interface PickOption<T extends string> { value: T; label: string; sub?: string; disabled?: boolean }

/** 下拉行：点开后菜单盖在“当前值”上。 */
export function PickRow<T extends string>({ id, title, sub, value, options, disabled, onPick }: {
  id?: string; title: ReactNode; sub?: ReactNode; value: T; options: PickOption<T>[]; disabled?: boolean; onPick: (value: T) => void
}) {
  const [open, setOpen] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  const items: PopupItem[] = options.map(option => ({ key: option.value, title: option.label, sub: option.sub, disabled: option.disabled, checked: option.value === value, onSelect: () => onPick(option.value) }))
  return <>
    <button type="button" id={id} value={value} className="mx-row" aria-haspopup="menu" aria-expanded={open} disabled={disabled}
      data-held={open ? '1' : undefined} onClick={() => setOpen(true)}>
      <RowMain title={title} sub={sub} />
      <span ref={anchor} className="mx-row-v" style={open ? { visibility: 'hidden' } : undefined}><span>{options.find(option => option.value === value)?.label}</span><Icon name="unfold_more" /></span>
    </button>
    <Popup open={open} anchor={anchor} items={items} onClose={() => setOpen(false)} />
  </>
}

export function InputRow({ title, end, ...input }: { title: string; end?: ReactNode } & InputHTMLAttributes<HTMLInputElement>) {
  return <label className="mx-row" data-off={input.disabled ? '1' : undefined}><span className="mx-row-t">{title}</span><input className="mx-inline" {...input} />{end}</label>
}

/** 地址行：一行放得下时与其他行一样；放不下时改为上下两行并换行显示，域名和端口都能看全。 */
export function AddressRow({ id, title, value, placeholder, disabled, end, onChange }: {
  id: string; title: string; value: string; placeholder?: string; disabled?: boolean; end?: ReactNode; onChange: (value: string) => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    const area = field.current
    const row = area?.closest<HTMLElement>('.mx-row')
    if (!area || !row) return
    const fit = () => {
      row.classList.remove('is-stack')
      area.style.height = ''
      const style = getComputedStyle(area), context = document.createElement('canvas').getContext('2d')
      if (!context || !area.clientWidth) return
      context.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
      if (context.measureText(area.value).width + 2 <= area.clientWidth) return
      row.classList.add('is-stack')
      area.style.height = '0'
      area.style.height = `${area.scrollHeight}px`
    }
    fit()
    let width = window.innerWidth
    const resize = () => { if (width !== window.innerWidth) { width = window.innerWidth; fit() } }
    window.addEventListener('resize', resize)
    void document.fonts?.ready.then(fit)
    return () => window.removeEventListener('resize', resize)
  }, [value])
  return <label className="mx-row" data-off={disabled ? '1' : undefined}><span className="mx-row-t">{title}</span>
    <textarea ref={field} id={id} className="mx-inline" rows={1} inputMode="url" enterKeyHint="go" autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}
      placeholder={placeholder} value={value} disabled={disabled}
      onChange={event => onChange(event.target.value.replace(/[\r\n]+/g, ''))}
      onKeyDown={event => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
        event.preventDefault()
        const form = event.currentTarget.form
        if (!form?.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled) form?.requestSubmit()
      }} />{end}</label>
}

export function SliderRow({ title, value, min, max, step = 1, unit = '', format, disabled, onChange }: {
  format?: (value: number) => string
  title: string; value: number; min: number; max: number; step?: number; unit?: string; disabled?: boolean; onChange: (value: number) => void
}) {
  return <div className="mx-slider-row" data-off={disabled ? '1' : undefined}>
    <div className="mx-slider-head"><b>{title}</b><span className="mx-tnum">{format ? format(value) : `${value}${unit}`}</span></div>
    <div className="mx-slider"><i style={{ '--p': Math.min(1, Math.max(0, (value - min) / (max - min))) } as CSSProperties} />
      <input type="range" aria-label={title} min={min} max={max} step={step} value={value} disabled={disabled} onChange={event => onChange(Number(event.target.value))} /></div>
  </div>
}

export function Seg<T extends string>({ label, value, options, disabled, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; disabled?: boolean; onChange: (value: T) => void
}) {
  const index = options.findIndex(option => option.value === value) // 当前值可能不在选项里：设备不支持投屏，但房间正在投屏
  return <div className="mx-seg" role="group" aria-label={label} style={{ '--n': options.length, '--i': Math.max(0, index) } as CSSProperties}>
    {index >= 0 && <i aria-hidden="true" />}
    {options.map(option => <button key={option.value} type="button" aria-pressed={option.value === value} disabled={disabled} onClick={() => onChange(option.value)}>{option.label}</button>)}
  </div>
}

/** 一页：顶栏、大标题和滚动区。大标题滚过三分之一时淡出，顶栏小标题升起。 */
export function Page({ title, sub, back, actions, className, children }: {
  title: string; sub?: ReactNode; back?: () => void; actions?: ReactNode; className?: string; children: ReactNode
}) {
  const scroll = useRef<HTMLDivElement>(null), bar = useRef<HTMLElement>(null), large = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const area = scroll.current, header = bar.current, heading = large.current
    if (!area || !header || !heading) return
    let timer = 0
    const update = () => {
      const y = area.scrollTop, limit = heading.offsetHeight || 1, progress = Math.min(1, Math.max(0, y / limit * 3))
      heading.style.opacity = String(1 - progress)
      heading.style.filter = progress > .02 && progress < 1 && document.documentElement.dataset.glass !== 'solid' ? `blur(${8 * progress}px)` : ''
      header.dataset.collapsed = progress >= 1 ? '1' : '0'
      header.dataset.over = y > limit * .5 ? '1' : '0'
      window.clearTimeout(timer)
      if (y > 0 && y < limit) timer = window.setTimeout(() => {
        if (area.contains(document.activeElement) && document.activeElement?.matches('input, textarea')) return // 正在输入时不自动滚动
        area.scrollTo({ top: y < limit / 2 ? 0 : limit, behavior: 'smooth' })
      }, 140)
    }
    area.addEventListener('scroll', update, { passive: true })
    update()
    return () => { window.clearTimeout(timer); area.removeEventListener('scroll', update) }
  }, [])
  return <>
    <header ref={bar} className="mx-bar">
      {back && <IconBtn icon="arrow_back" label="返回" onClick={back} />}
      <div className="mx-bar-title" aria-hidden="true"><span className="mx-ell">{title}</span></div>
      <span className="mx-bar-sp" />{actions}
    </header>
    <div ref={scroll} className={cx('mx-scroll mx-swap', className)}>
      <div ref={large} className="mx-large"><h1>{title}</h1>{sub && <p>{sub}</p>}</div>
      {children}
    </div>
  </>
}

/** 上下结构的输入框：内容较长（地址、路径、密钥）时用，放不进一行的都走这里。 */
export function TextField({ label, error, hint, secret, ...input }: {
  label: string; error?: string; hint?: ReactNode; secret?: boolean
} & InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false)
  return <div className="md-text">
    <label>
      <span className="md-text-l">{label}</span>
      <span className="mx-field" data-bad={error ? '' : undefined}>
        <input autoCapitalize="none" autoComplete="off" spellCheck={false} aria-invalid={error ? true : undefined} {...input} type={secret && !shown ? 'password' : input.type ?? 'text'} />
      </span>
    </label>
    {secret && <IconBtn className="md-text-eye" icon={shown ? 'visibility_off' : 'visibility'} label={shown ? '隐藏密码' : '显示密码'} disabled={input.disabled} onClick={() => setShown(!shown)} />}
    {error ? <p className="mx-st-bad" role="alert">{error}</p> : hint && <p>{hint}</p>}
  </div>
}
