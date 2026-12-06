import {createContext} from 'react';

export const AssetCenterNavigation=createContext<{
 open(name?:string):void;
 target?:{name?:string};
}|undefined>(undefined);
