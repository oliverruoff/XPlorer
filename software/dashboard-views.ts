export const dashboardViews={
  Cockpit:'/',
  Overview:'/overview',
  Map:'/map',
  Sounds:'/sounds',
  Sensors:'/sensors',
  'Pi terminal':'/pi-terminal',
  Settings:'/settings',
  Logs:'/logs'
} as const;

export type View=keyof typeof dashboardViews;

export const easyAlias='/easy';

export function dashboardView(pathname:string):View {
  const views=Object.keys(dashboardViews) as View[];
  return views.find(view=>dashboardViews[view]===pathname)??'Cockpit';
}
