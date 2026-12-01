const TZ = 'Asia/Shanghai'

const FORMATTER = new Intl.DateTimeFormat('en-CA', {
  timeZone: TZ,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})

/**
 * 把时间拆成落盘需要的几段。固定用本机所在时区，避免 UTC 导致的跨日错位。
 * @param {Date} [when]
 */
export function timeParts(when = new Date()) {
  const parts = Object.fromEntries(
    FORMATTER.formatToParts(when).map((part) => [part.type, part.value]),
  )
  const date = `${parts.year}-${parts.month}-${parts.day}`
  return {
    date,
    hms: `${parts.hour}${parts.minute}${parts.second}`,
    iso: `${date}T${parts.hour}:${parts.minute}:${parts.second}+08:00`,
  }
}
