import type { Agent, DeviceRow, DeviceRoute } from './api.ts';

type TargetLists = {
  devices: { data: DeviceRow[] | undefined; error: unknown };
  routes: { data: DeviceRoute[] | undefined; error: unknown };
};

export function eligibleExecutionDevices(devices: DeviceRow[] | undefined, agent?: Agent) {
  return devices?.filter(device => agent && device.eligibleAgents.includes(agent.id) && device.active) ?? [];
}

export const deviceStatus = (device: DeviceRow) => device.online ? '在线' : device.claimsPaused ? '暂不接单' : '离线等待';
export const deviceLabel = (device: DeviceRow) => device.name + (device.online ? '' : ' · ' + deviceStatus(device));

export function executionTargetState(targets: TargetLists, agent: Agent, value: string) {
  const { devices, routes } = targets;
  const choices = eligibleExecutionDevices(devices.data, agent);
  const policy = routes.data?.find(route => route.agent === agent.id);
  const actualDefault = choices.find(device => device.id === policy?.selected);
  const available = choices.filter(device => device.readyAgents.includes(agent.id));
  const candidates = available.length ? available : choices;
  const implied = actualDefault ?? (!policy?.primary && agent.executionCapabilities.remote && candidates.length === 1
    ? candidates[0] : undefined);
  const ready = !!devices.data && !!routes.data && !devices.error && !routes.error;
  const needsChoice = !!(ready && (policy?.primary || agent.executionCapabilities.remote) && !implied);
  const selected = choices.find(device => device.id === value);
  const summary = value ? selected ? deviceLabel(selected) : ready ? '所选设备不可用' : '正在核对设备'
    : needsChoice ? (choices.length ? '请选择设备' : '尚无获授权的设备') : implied ? '自动 · ' + deviceLabel(implied) : agent.executionCapabilities.remote
      ? '按项目规则' : agent.executionCapabilities.available ? '工作台主机' : '暂不可运行';
  return { choices, policy, implied, ready, needsChoice, selected, summary, failed: !!(devices.error || routes.error) };
}

/** Only ask for a choice when alternatives exist. Never replace an explicitly picked device after revocation. */
export function consultationTarget(targets: TargetLists, agent: Agent, value: string) {
  const { choices, policy, implied, selected, ready, needsChoice, failed } = executionTargetState(targets, agent, value);
  const mustCheck = !!value || agent.executionCapabilities.remote || !!policy?.primary;
  const pending = mustCheck && !ready;
  const unavailable = ready && needsChoice && !choices.length;
  const removed = !!value && ready && !selected;
  const choose = !value && needsChoice && !!choices.length;
  const current = value ? selected : implied;
  const waiting = current && !current.readyAgents.includes(agent.id);
  const label = (row: DeviceRow) => row.online && !row.readyAgents.includes(agent.id)
    ? row.name + ' · 未就绪' : deviceLabel(row);
  const hint = pending ? failed ? '设备状态暂时无法核对' : '正在核对设备'
    : unavailable ? '尚无可用设备' : removed ? '原设备已不可用' : '';
  const single = ready && !removed && implied && choices.length === 1;
  const auto = implied ? '自动 · ' + label(implied) : needsChoice ? '请选择设备' : '工作台主机';
  const options = !ready || single || unavailable || (!removed && !choices.length) ? [] : [
    ...(removed ? [{ id: value, label: '请重新选择', disabled: true }] : []),
    { id: '', label: auto, disabled: needsChoice },
    ...choices.map(row => ({ id: row.id, label: label(row), disabled: false })),
  ];
  return {
    blocked: pending || unavailable || removed || choose,
    hint, unavailable, retry: pending && failed, waiting: !!waiting,
    deviceLabel: single ? (value ? label(implied) : auto) : undefined,
    choices: options, selected: value,
  };
}
