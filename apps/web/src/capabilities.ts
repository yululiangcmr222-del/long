interface ComposerState {
  active:boolean;runId?:string;stopping:boolean;steering:boolean;
  text:boolean;images:boolean;workspace:boolean;loading:boolean;blocked:boolean;recovery:boolean;
}

// Derive controls and keyboard admission from the same snapshot. The server
// independently validates ownership, run identity and any recovery requirement.
export function capabilities(s:ComposerState){
  const ready=!s.loading && !s.recovery;
  const running=s.active && !!s.runId && !s.stopping;
  return {
    send:ready && !s.active && !s.blocked && (s.text || s.images),
    steer:ready && running && !s.steering && s.text && !s.images,
    stop:running,
    upload:ready && !s.active && s.workspace,
  };
}
