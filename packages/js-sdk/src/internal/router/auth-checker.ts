/**
 * 能力-权限矩阵检查
 * 对应 Go 版本: internal/router/auth_checker.go
 */

import { AuthType, PermissionLevel } from '../../model/credential';
import { PermissionError } from '../../model/errors';

export type Capability =
  | 'GetAgentList'
  | 'GetAgentStatus'
  | 'StartAspStream'
  // Skill 相关能力
  | 'GetSkill'
  | 'ListSkills'
  | 'ListInstalledSkills'
  | 'ListCategories'
  | 'SetSkillEnabled'
  | 'GetOperationTask'
  | 'BatchGetOperationTask'
  | 'ListAgentAuthedSkills'
  | 'EntInstallSkills'
  | 'EntUninstallSkills'
  // Model 相关能力
  // Credit 相关能力
  | 'DescribeCreditPackageAgents'
  | 'DescribeCreditUsageInfo'
  // Desktop 相关能力
  | 'DescribeDesktops'
  | 'ApproveFotaUpdate'
  | 'GenerateSceneUrl'
  | 'GenerateSceneKey';

const capabilityMatrix: Partial<Record<AuthType, Set<Capability>>> = {
  [AuthType.AuthCode]: new Set([
    'GetAgentList',
    'GetAgentStatus',
    'StartAspStream',
    // Skill 相关能力
    'GetSkill',
    'ListSkills',
    'ListInstalledSkills',
    'ListCategories',
    'SetSkillEnabled',
    'GetOperationTask',
    'BatchGetOperationTask',
    'ListAgentAuthedSkills',
    'EntInstallSkills',
    'EntUninstallSkills',
    // Model 相关能力
    // Credit 相关能力
    'DescribeCreditPackageAgents',
    'DescribeCreditUsageInfo',
    // Desktop 相关能力
    'DescribeDesktops',
    'ApproveFotaUpdate',
    'GenerateSceneUrl',
    'GenerateSceneKey',
  ]),
};

export class AuthChecker {
  static check(capability: Capability, authType: AuthType): void {
    const allowed = capabilityMatrix[authType === AuthType.LoginToken ? AuthType.AuthCode : authType];
    if (!allowed || !allowed.has(capability)) {
      throw new PermissionError(
        `Capability ${capability} not allowed for auth type ${authType}`
      );
    }
  }
}
