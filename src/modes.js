// Treat a misspelled pause or limit as a configuration fault. Never log supplied values.
export function validateModes(env){
  if(![undefined,'paused'].includes(env.POSTBOX_DISPATCH))
    throw Error('Invalid POSTBOX_DISPATCH. Omit it or set paused.');
  if(![undefined,'off','preview','enforce'].includes(env.POSTBOX_NOTIFY))
    throw Error('Invalid POSTBOX_NOTIFY. Use off or preview for release.');
}
