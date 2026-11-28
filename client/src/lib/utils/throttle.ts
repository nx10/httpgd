// Leading-edge throttle: a call after a quiet window runs at once. Calls
// within `ms` of a run are folded into one run with the latest arguments when
// the window ends. `settled` runs once a whole window passes without calls.
export function throttle<A extends unknown[]>(
  fn: (...args: A) => void,
  ms: number,
  settled?: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let pending: A | undefined;

  const tick = () => {
    if (pending) {
      const args = pending;
      pending = undefined;
      timer = setTimeout(tick, ms);
      fn(...args);
    } else {
      timer = undefined;
      settled?.();
    }
  };

  const call = (...args: A) => {
    if (timer !== undefined) {
      pending = args;
      return;
    }
    timer = setTimeout(tick, ms);
    fn(...args);
  };

  call.cancel = () => {
    clearTimeout(timer);
    timer = undefined;
    pending = undefined;
  };

  return call;
}
