import { AgentHeartbeat } from '../types';

export const BRIDGE_SUPPORTED_PROTOCOL_MIN = 1;
export const BRIDGE_SUPPORTED_PROTOCOL_MAX = 1;
export const REQUIRED_BRIDGE_CAPABILITIES = ['sync_v1', 'write_guard'] as const;
export const OPTIONAL_BRIDGE_CAPABILITIES = [
  'read_messages',
  'inspect_project',
  'library_details',
  'plc_probe',
] as const;

export interface ParsedSemver {
  major: number;
  minor: number;
  patch: number;
}

export interface HeartbeatProtocolEvaluation {
  protocolCompatible: boolean;
  protocolVersion?: number;
  inferredProtocolVersion?: number;
  missingRequiredCapabilities: string[];
  missingOptionalCapabilities: string[];
  reasons: string[];
}

export function parseSemver(version: string | undefined | null): ParsedSemver | null {
  if (!version) {
    return null;
  }
  const match = /^\s*v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/i.exec(String(version));
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

export function compareSemver(a: string | undefined | null, b: string | undefined | null): number | null {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) {
    return null;
  }
  if (pa.major !== pb.major) return pa.major < pb.major ? -1 : 1;
  if (pa.minor !== pb.minor) return pa.minor < pb.minor ? -1 : 1;
  if (pa.patch !== pb.patch) return pa.patch < pb.patch ? -1 : 1;
  return 0;
}

export function evaluateHeartbeatProtocol(hb: AgentHeartbeat | null): HeartbeatProtocolEvaluation {
  if (!hb) {
    return {
      protocolCompatible: false,
      missingRequiredCapabilities: [],
      missingOptionalCapabilities: [],
      reasons: ['Bridge is offline.'],
    };
  }

  const reasons: string[] = [];
  const missingRequired: string[] = [];
  const missingOptional: string[] = [];

  if (hb.protocolVersion !== undefined) {
    if (
      !Number.isInteger(hb.protocolVersion) ||
      hb.protocolVersion < BRIDGE_SUPPORTED_PROTOCOL_MIN ||
      hb.protocolVersion > BRIDGE_SUPPORTED_PROTOCOL_MAX
    ) {
      reasons.push(
        `Unsupported Bridge protocol version ${String(hb.protocolVersion)} (supported: ${BRIDGE_SUPPORTED_PROTOCOL_MIN}..${BRIDGE_SUPPORTED_PROTOCOL_MAX}).`
      );
    }
  }

  const onlineRead = hb.safetyFirewall === 'approved_online_read_only' &&
    hb.protocolVersion === 1 && Array.isArray(hb.capabilities) &&
    hb.capabilities.includes('online_session_v1') && hb.capabilities.includes('online_watch_v1');
  if (hb.safetyFirewall !== undefined && hb.safetyFirewall !== 'offline_only_no_plc_execution' && !onlineRead) {
    reasons.push(`Unexpected Bridge safety firewall declaration: ${String(hb.safetyFirewall)}.`);
  }

  if (typeof hb.writeCompatible !== 'boolean') {
    reasons.push('Bridge heartbeat does not report writeCompatible guard.');
  }

  if (hb.capabilities !== undefined) {
    if (!Array.isArray(hb.capabilities) || hb.capabilities.some((c) => typeof c !== 'string' || !c.trim())) {
      reasons.push('Bridge heartbeat reported malformed capabilities.');
    } else {
      for (const reqCap of REQUIRED_BRIDGE_CAPABILITIES) {
        if (!hb.capabilities.includes(reqCap)) {
          missingRequired.push(reqCap);
        }
      }
      if (missingRequired.length > 0) {
        reasons.push(`Bridge is missing required capabilities: ${missingRequired.join(', ')}.`);
      }
      for (const optCap of OPTIONAL_BRIDGE_CAPABILITIES) {
        if (!hb.capabilities.includes(optCap)) {
          missingOptional.push(optCap);
        }
      }
    }
  } else if (hb.protocolVersion !== undefined) {
    // Explicit protocolVersion heartbeats (v0.8.0+) must declare their required capabilities list.
    missingRequired.push(...REQUIRED_BRIDGE_CAPABILITIES);
    reasons.push(
      `Bridge declares protocolVersion ${hb.protocolVersion} without required capabilities list (${REQUIRED_BRIDGE_CAPABILITIES.join(', ')}).`
    );
  } else {
    // True legacy protocol v1 Bridge (no protocolVersion field) without explicit capabilities list.
    const ver = parseSemver(hb.agentVersion);
    if (ver) {
      if (ver.major === 0 && ver.minor < 6) {
        missingOptional.push('library_details');
      }
      if (ver.major === 0 && ver.minor < 5) {
        missingOptional.push('read_messages');
      }
    }
  }

  const protocolCompatible = reasons.length === 0;
  return {
    protocolCompatible,
    protocolVersion: hb.protocolVersion,
    inferredProtocolVersion: hb.protocolVersion ?? (protocolCompatible ? 1 : undefined),
    missingRequiredCapabilities: missingRequired,
    missingOptionalCapabilities: missingOptional,
    reasons,
  };
}
