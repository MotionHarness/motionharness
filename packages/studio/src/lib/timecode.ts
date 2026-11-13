/** Minutes, seconds and hundredths ("01:02.50"): the transport, 修改单 and the To Agent
 * row all read time this way. */
export const timecode=(seconds:number)=>{const whole=Math.max(0,seconds),minutes=Math.floor(whole/60);return `${String(minutes).padStart(2,'0')}:${(whole-minutes*60).toFixed(2).padStart(5,'0')}`;};
