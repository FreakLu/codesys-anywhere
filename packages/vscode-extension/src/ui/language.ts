import zh from './zh.json';

const catalogs: Record<string,Record<string,string>> = {zh};
let messages: Record<string,string> = {};

export function configureLanguage(locale: string) {
  const key = locale.toLowerCase().replace(/_/g, '-');
  messages = catalogs[key] ?? catalogs[key.split('-')[0]] ?? {};
}

export function tr(label: string): string {
  return Object.prototype.hasOwnProperty.call(messages,label) ? messages[label] : label;
}

export function translateStatus(label:string) {
  return label.replace(/^([A-Z -]+?)(?= \[| · |$)/, part => tr(part));
}
