export interface PlaybackFailure {
 readonly operation: 'play';
 readonly time: number;
 readonly occurredAt: number;
 readonly message: string;
}
export interface PlaybackDiagnostics {
 readonly starting?: true;
 readonly error?: string;
 readonly lastFailure?: PlaybackFailure;
}
export function createPlaybackDiagnostics() {
 let lastFailure: PlaybackFailure | undefined, error: string | undefined;
 return {
  fail(cause: unknown, time: number) {
   error = cause instanceof Error ? cause.message : String(cause);
   lastFailure = Object.freeze({operation: 'play', time, occurredAt: Date.now(), message: error});
  },
  started() { error = undefined; },
  read(starting = false): PlaybackDiagnostics {
   return {...(starting ? {starting: true as const} : {}), ...(error ? {error} : {}), ...(lastFailure ? {lastFailure} : {})};
  },
 };
}
