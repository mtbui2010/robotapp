// A robot the user picked but that did not answer cannot become the active one (the panel keeps the robot it was using, so
// cameras, skills and runs never point at a robot that is not there). Without more, such a robot could be neither edited nor
// removed (both buttons act on the active robot). The panel therefore remembers the failed pick, in a state of its own (the
// reconnect to the kept robot resets the Robot Agent badge, so the failure cannot live there), and offers Edit / Remove for it.

/** A pick that failed: the robot that did not answer and the robot that stayed in use ('' when there was none). */
export interface FailedPick { name: string; previous: string }

/** The text of a failed pick: which robot did not answer and which one is still in use. */
export const unreachableMessage = (name: string, previous: string): string =>
  previous ? `"${name}" unreachable — kept "${previous}"` : `"${name}" unreachable`

/** The failed robot the panel offers Edit / Remove for: only while it is still in the list and is not the robot in use. */
export function failedRobotToManage(failed: FailedPick | null, robots: { name: string }[], active: string): string | null {
  if (!failed) return null                                      // no failed pick to act on
  if (failed.name === active) return null                       // it became the active robot: the normal buttons cover it
  return robots.some(r => r.name === failed.name) ? failed.name : null   // removed or renamed meanwhile: nothing to offer
}
