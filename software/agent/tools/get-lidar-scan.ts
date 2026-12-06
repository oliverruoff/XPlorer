import {robotTool} from '../tool.ts';

export default robotTool('get-lidar-scan',
  'Read the latest live 360° LiDAR sweep. Returns 360 distance samples in meters, indexed counterclockwise from −180° in the laser frame. Null means no usable return. Use laserYawDegrees to relate the scan to the robot orientation when calibrated. This tool is read-only.');
