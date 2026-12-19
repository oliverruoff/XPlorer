import {createContext,useContext} from 'react';

export const RobotName=createContext('XPlorer');
export const useRobotName=()=>useContext(RobotName);
