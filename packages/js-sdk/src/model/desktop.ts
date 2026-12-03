/**
 * Desktop（桌面/FOTA 升级）模型定义
 * 对应 Go 版本: model/desktop.go
 */

/**
 * ProtocolType 流化协议类型
 * 用于 DescribeDesktops 接口的 ProtocolType 参数。
 *
 * - HDX: HDX 协议
 * - ASP: ASP 协议（默认）
 */
export enum ProtocolType {
  /** HDX 协议 */
  HDX = '0',
  /** ASP 协议（默认） */
  ASP = '1',
}

/**
 * FotaUpdate 包含 FOTA（Firmware Over The Air）升级信息。
 * 对应 Go 版本: model.FotaUpdate
 */
export interface FotaUpdate {
  /**
   * NewDcdVersion 表示可升级到的目标 DCD 版本。
   * 当字段为空字符串时表示当前桌面无可用升级。
   */
  newDcdVersion: string;
  /**
   * CurrentAppVersion 表示当前桌面已安装的应用版本（即"当前版本"）。
   * 来源：DescribeDesktops 接口响应中的 FotaUpdate.CurrentAppVersion。
   * 可能为 undefined 或空串（部分桌面/区域不返回）。
   */
  currentAppVersion?: string;
  /**
   * NewAppVersion 表示可升级到的目标应用版本。
   * 来源：DescribeDesktops 接口响应中的 FotaUpdate.NewAppVersion。
   */
  newAppVersion?: string;
  /**
   * ReleaseNote 升级说明（发布备注）。
   * 来源：DescribeDesktops 接口响应中的 FotaUpdate.ReleaseNote。
   */
  releaseNote?: string;
  /**
   * Size 升级包大小（字节）。
   * 来源：DescribeDesktops 接口响应中的 FotaUpdate.Size。
   */
  size?: number;
}

/**
 * Desktop 表示桌面实例信息。
 * 对应 Go 版本: model.Desktop
 */
export interface Desktop {
  /** 桌面 ID（DesktopId） */
  desktopId: string;
  /** 桌面名称（DesktopName） */
  desktopName: string;
  /** 桌面状态（DesktopStatus） */
  status: string;
  /**
   * FOTA 升级信息。仅当请求 DescribeDesktops 时设置 QueryFotaUpdate=true，
   * 并且当前桌面存在可用升级时才会返回非空值。
   */
  fotaUpdate?: FotaUpdate;
}

/**
 * DescribeDesktops 接口的返回结果。
 * 对应 Go 版本: model.DesktopList
 */
export interface DesktopList {
  /** 桌面列表 */
  desktops: Desktop[];
  /**
   * NextToken 表示下一页分页 token。
   * 当为空字符串或 undefined 时表示没有更多数据。
   */
  nextToken?: string;
}
