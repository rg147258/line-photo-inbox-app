export const autoStartStatusHint=status=>status?.error?`${status.error}${status.errorCode?`（${status.errorCode}）`:''}`:'';
