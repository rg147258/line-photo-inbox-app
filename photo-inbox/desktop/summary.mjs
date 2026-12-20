// 連線尚在建立時只提示等待。收件中斷、憑證失效或重試失敗才升級。
export function connectionSeverity({running, connection: c}) {
  if (!running || c.credentials === 'rejected' || c.error ||
      !['running', 'starting'].includes(c.tunnel) ||
      ['failed', 'unreachable'].includes(c.webhook)) return 'critical';
  if (c.tunnel !== 'running' || c.credentials !== 'accepted' ||
      c.webhook !== 'configured') return 'warn';
  return 'normal';
}