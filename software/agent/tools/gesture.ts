import {robotTool} from '../tool.ts';
export default robotTool('gesture','Make one small physical gesture: nod (two forward/back wiggles), shake (left/right head shake), look-left or look-right (turn and stay facing that way). Use intent=request for explicit user requests, including a visual search, and intent=reaction for a conversational yes/no. Wait for the result. Do not retry if blocked.');
