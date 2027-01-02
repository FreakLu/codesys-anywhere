declare const __CA_PACKAGE_BUILD__: string;
export const AGENT_TOOLS_VERSION = typeof __CA_PACKAGE_BUILD__ === 'string' ? __CA_PACKAGE_BUILD__ : '0.9.0';
