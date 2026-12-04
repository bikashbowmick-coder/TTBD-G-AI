import type { AgentDoc } from '../types/ttbd';

export const AGENT_HEARTBEAT_TIMEOUT_MS = 45_000;

export interface EffectiveAgentState {
  isConnected: boolean;
  effectiveStatus: AgentDoc['status'];
  secondsSinceHeartbeat: number | null;
  stale: boolean;
}

export function getEffectiveAgentStatus(
  agent: AgentDoc | null | undefined,
  nowMs: number = Date.now()
): EffectiveAgentState {
  if (!agent) {
    return {
      isConnected: false,
      effectiveStatus: 'offline',
      secondsSinceHeartbeat: null,
      stale: false,
    };
  }

  const parsedHeartbeat = agent.lastHeartbeatAt ? Date.parse(agent.lastHeartbeatAt) : NaN;
  if (Number.isNaN(parsedHeartbeat)) {
    return {
      isConnected: false,
      effectiveStatus: agent.status === 'stopped' ? 'stopped' : 'offline',
      secondsSinceHeartbeat: null,
      stale: true,
    };
  }

  const ageMs = Math.max(0, nowMs - parsedHeartbeat);
  const secondsSinceHeartbeat = Math.floor(ageMs / 1000);
  const stale = ageMs > AGENT_HEARTBEAT_TIMEOUT_MS;

  if (agent.status === 'offline' || stale) {
    return {
      isConnected: false,
      effectiveStatus: 'offline',
      secondsSinceHeartbeat,
      stale,
    };
  }

  if (agent.status === 'stopped') {
    return {
      isConnected: !stale,
      effectiveStatus: 'stopped',
      secondsSinceHeartbeat,
      stale,
    };
  }

  return {
    isConnected: true,
    effectiveStatus: agent.status,
    secondsSinceHeartbeat,
    stale: false,
  };
}

export function formatHeartbeatAge(seconds: number | null): string {
  if (seconds === null) return 'No heartbeat yet';
  if (seconds < 5) return 'Just now';
  if (seconds < 60) return `${seconds}s ago`;
  const mins = Math.floor(seconds / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  return `${hrs}h ago`;
}
