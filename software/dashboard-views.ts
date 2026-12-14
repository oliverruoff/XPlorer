export const dashboardViews={
  Overview:'/overview',
  Easy:'/easy',
  Map:'/map',
  Drive:'/drive',
  Sounds:'/sounds',
  Sensors:'/sensors',
  'Pi terminal':'/pi-terminal',
  Settings:'/settings',
  Logs:'/logs'
} as const;

export type View=keyof typeof dashboardViews;

export function dashboardView(pathname:string):View {
  const views=Object.keys(dashboardViews) as View[];
  return views.find(view=>dashboardViews[view]===pathname)??'Overview';
}
