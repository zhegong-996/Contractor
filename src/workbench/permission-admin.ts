import type { ProjectInvite } from './project-invitations.ts';
import { randomBytes } from 'node:crypto';
import { ROLE_LABELS, CONSOLE_ROLES, type ConsoleAuth, type ConsoleRole } from '../console-auth.ts';
import { rbacEnforce } from '../rbac.ts';
import type { Collaboration } from './collaboration.ts';
import { WorkbenchError } from './errors.ts';
export function permissionAdmin(auth: ConsoleAuth, work: Collaboration) {
  const invitations = new Map<string, { actor: string; role: ConsoleRole; salt?: string; scope?: ProjectInvite & { direct: boolean }; expires: number; token: string }>();
  function invalidate(username: string) {
    for (const [name, row] of invitations) if (username === name || row.actor === username || row.expires <= Date.now()) invitations.delete(name);
  }
  let queue = Promise.resolve();
  function serialize<T>(action: () => Promise<T>) {
    const result = queue.then(action);
    queue = result.then(() => {}, () => {});
    return result;
  }
  const privileged = (role: ConsoleRole) => role === 'owner' || role === 'admin';
  function manager(actor: string) {
    if (!work.canManageAccounts(actor)) throw new WorkbenchError('需要平台成员管理权限。', 403);
    const current = auth.listAccounts().find(row => row.username === actor && !row.disabled);
    return current?.role === 'owner' && rbacEnforce('user:' + actor, 'accounts-manage');
  }
  function manageable(actor: string, username: string) {
    const mayManagePrivileged = manager(actor);
    if (actor === username) throw new WorkbenchError('请在个人账号中管理自己的密码与会话。', 409);
    const row = auth.listAccounts().find(person => person.username === username);
    if (!row) throw new WorkbenchError('找不到平台账号。', 404);
    if (!mayManagePrivileged && privileged(row.role)) throw new WorkbenchError('由所有者管理管理员和所有者账号。', 403);
    return row;
  }
  const mayCreate = (actor: string, role: ConsoleRole) => {
    if (!manager(actor) && privileged(role)) throw new WorkbenchError('由所有者授予平台管理角色。', 403);
  };
  function list(actor: string) {
    const mayManagePrivileged = manager(actor);
    const rows = auth.listAccounts().map(row => ({
      name: row.username, ...work.profiles.view(row), role: row.role, enabled: !row.disabled, createdAt: row.createdAt,
      mayManage: row.username !== actor && (mayManagePrivileged || !privileged(row.role)),
    }));
    const rolePermissions = CONSOLE_ROLES.map(id => ({ id, label: ROLE_LABELS[id],
      capabilities: {
        collaborate: rbacEnforce(id, 'task-control'),
        createProject: rbacEnforce(id, 'project-create'),
        manageMembers: rbacEnforce(id, 'accounts-manage') || rbacEnforce(id, 'workspace-members-admin'),
        privilegedAccounts: id === 'owner' && rbacEnforce(id, 'accounts-manage'),
        manageModels: rbacEnforce(id, 'services-control'),
        manageQuotas: rbacEnforce(id, 'platform-quota-admin'),
      },
    }));
    return { rows, rolePermissions, projects: work.invitations.choices(actor),
      roles: CONSOLE_ROLES.filter(role => mayManagePrivileged || !privileged(role))
      .map(role => ({ id: role, label: ROLE_LABELS[role] })) };
  }
  function changes(actor: string) {
    manager(actor);
    return auth.readAudit(240).flatMap(entry => {
      if (!entry || typeof entry !== 'object') return [];
      const row = entry as { action?: string; at?: string; actor?: string; username?: string; role?: string };
      if (!row.at || !row.actor || !row.action?.startsWith('account.')) return [];
      return [{ action: row.action, at: row.at, actor: row.actor, username: row.username, role: row.role }];
    }).slice(-30).reverse();
  }
  return {
    list, changes,
    invite(actor: string, username: string, role?: ConsoleRole, target?: ProjectInvite) {
      return serialize(async () => {
        manager(actor);
        const existing = auth.listAccounts().find(row => row.username === username);
        if (existing) {
          manageable(actor, username);
          if (target || role || existing.disabled || privileged(existing.role)) throw new WorkbenchError('该账号不可邀请，请核对账号和权限。', 409);
        } else {
          if (!role || !/^[a-zA-Z0-9_-]{2,32}$/.test(username)) throw new WorkbenchError('请填写新账号和角色。', 400);
          mayCreate(actor, role);
        }
        if (role === 'viewer' && target?.role === 'collaborator') throw new WorkbenchError('平台只读账号只能以只读身份加入项目。', 409);
        const scope = existing ? undefined : work.invitations.validate(actor, username, target);
        for (const [name, entry] of invitations) if (entry.expires <= Date.now()) invitations.delete(name);
        const token = randomBytes(32).toString('hex');
        const expires = Date.now() + 900000;
        invitations.set(username, { actor, role: existing?.role ?? role!, salt: existing?.salt, token, expires, scope });
        auth.audit('account.invited', actor, { username });
        return { token, expires };
      });
    },
    activate(token: string, password: string) {
      return serialize(async () => {
        const entry = [...invitations].find(([, i]) => i.token === token);
        const expired = () => new WorkbenchError('链接已失效，请联系管理员重新生成。', 403);
        if (!entry) throw expired();
        const [username, i] = entry;
        invitations.delete(username);
        if (i.expires <= Date.now()) throw expired();
        mayCreate(i.actor, i.role);
        if (i.salt) {
          const row = manageable(i.actor, username);
          if (row.disabled || row.role !== i.role || row.salt !== i.salt || privileged(row.role)) throw expired();
          auth.changePassword(username, password, i.actor);
        } else {
          if (auth.listAccounts().some(a => a.username === username)) throw expired();
          const scope = work.invitations.validate(i.actor, username, i.scope, i.scope);
          await auth.createAccount(username, password, i.role, i.actor);
          if (scope) return { username, ...work.invitations.join(i.actor, username, scope) };
        }
        return { username };
      });
    },
    changeRole(actor: string, username: string, role: ConsoleRole) {
      return serialize(async () => {
        const prior = manageable(actor, username);
        if (!manager(actor) && privileged(role)) throw new WorkbenchError('由所有者授予平台管理角色。', 403);
        if (prior.role === role) return;
        if (role === 'viewer') work.guardAccountWithdrawal(username);
        invalidate(username);
        await auth.setRole(actor, username, role);
        if (role === 'viewer') work.withdrawAccountAuthority(username);
      });
    },
    setEnabled(actor: string, username: string, enabled: boolean) {
      return serialize(async () => {
        const prior = manageable(actor, username);
        if ((!prior.disabled) === enabled) return;
        if (!enabled) work.guardAccountWithdrawal(username);
        invalidate(username);
        await auth.setDisabled(actor, username, !enabled);
        if (!enabled) work.withdrawAccountAuthority(username);
      });
    },
    endSessions(actor: string, username: string) {
      return serialize(async () => {
        manageable(actor, username);
        invalidate(username);
        auth.revokeSessions(username);
        auth.audit('account.sessions-revoked', actor, { username });
      });
    },
    changePassword(actor: string, current: string, password: string) {
      return serialize(async () => {
        try { auth.verifyPassword(actor, current); }
        catch (error) { throw new WorkbenchError((error as Error).message, 403); }
        invalidate(actor);
        auth.changePassword(actor, password);
      });
    },
  };
}
