import {robotTool} from '../tool.ts';
export default robotTool('drive-distance', 'For an explicit request to drive straight, use this even in remote mode. Distance in metres: positive forward, negative backward, maximum 2 m. Wait for the result and report measured displacement or the actual reason for a stop. Never retry a blocked movement automatically.');
