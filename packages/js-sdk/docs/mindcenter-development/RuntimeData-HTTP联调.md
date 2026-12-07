# Runtime List/Get HTTP 联调

本次直接使用 fetch，不引入外部SDK，也不新增RuntimeManager。封装入口为内部的
`src/internal/integrate/cloudapi/runtime-http-client.ts`，正式Agent列表DTO仍需Payload协议。

## 已有封装

已发布Get使用`{ getUrl: POP入口, protocol: 'pop', encoding: 'form' }`。Action=GetRuntimeData、Version=2021-09-03；业务参数在Query，登录态在表单。未指定protocol的direct模式仅为既有内部测试兼容，不代表已发布协议。

- `new RuntimeHttpClient(client.getAuthCodeCredential(), { getUrl, listUrl, encoding })`
- `getRuntimeData(ctx, { runtimeId, dataType?: 'agent.list' | 'agent.models' })`：默认agent.list，固定MaxSchemaVersion=1；返回runtimeId/schemaVersion/dataVersion/requestId?/payload。只解析业务JSON，尚不映射Agent DTO。
- `listRuntimeData(ctx, params?)`：返回服务端原始对象；params仅用于内部联调透传已确认的业务字段，不定义分页/列表DTO，不能覆盖登录凭据。
- 实现RuntimeDataTransport.read，可用于原有RuntimeDataReader/RuntimeAgentQuery。

每次请求先等待登录就绪，再读取当前LoginToken/SessionId和可选LoginRegionId。
匿名接口不使用AK/SK。保留大整数精度，拒绝HTTP/服务错误，超时/取消会中止HTTP请求；
不跟随重定向、不自动重试，不在错误中回显响应正文。

## 两种测试

### 已发布POP Get（不依赖List）

设置WUYING_RUNTIME_POP_LIVE=1、WUYING_RUNTIME_ID、WUYING_END_USER_ID，以及既有安全凭据环境变量，运行`npm run test:runtime-live -- --silent=false`。
此模式不要求List URL，使用当前SDK默认AppStream入口；只调用Get，不创建资源。普通运行默认跳过。
真实用例复用RuntimeHttpClient，失败只输出状态、Code和RequestId，不猜测Payload元素结构。
历史实测上海入口返回404 Runtime.NotFound；尚无成功业务数据。后续重测需资源登记/账号范围确认，不能将404转换为空Agent列表。

### 本地HTTP验证

`npm run test:runtime-http`

监听127.0.0.1随机端口，使用虚拟authCode执行GetStsToken→RefreshLoginToken→List/Get HTTP链路。
旧鉴权请求被测试拦截到本地服务，禁止其他网络；覆盖JSON/表单编码、凭据消费、
大整数、错误、重定向和超时。模拟List结构/路径只是测试fixture，不是服务端协议证据。

### 真实服务验证

`npm run test:runtime-live` 默认跳过；配置环境变量后启用：

| 环境变量 | 用途 |
| --- | --- |
| WUYING_RUNTIME_LIVE | 显式设为1才发起真实请求 |
| WUYING_AUTH_CODE | 可选；提供时直接使用，可能只能消费一次；未提供则走以下AK/SK换票 |
| ECD_QUANXI_AK | GetAuthCode使用的AccessKey ID，不写入代码 |
| ECD_QUANXI_SK | GetAuthCode使用的AccessKey Secret，不写入代码 |
| WUYING_END_USER_ID | 未提供authCode时必填，指定获取登录态的既有用户，不自动创建用户 |
| WUYING_CLIENT_ID | 与该登录流程匹配的ClientId |
| WUYING_RUNTIME_GET_URL | 仅direct联调使用的完整Get URL；POP专用用例不读取此变量 |
| WUYING_RUNTIME_LIST_URL | 完整List URL，必须由接口方提供，不猜路径 |
| WUYING_RUNTIME_ENCODING | json或form，按真实服务约定选择 |
| WUYING_RUNTIME_ID | Get查询的Runtime |
| WUYING_LOGIN_REGION_ID | 可选；办公网络登录按协议提供 |
| WUYING_RUNTIME_LIST_PARAMS | 可选JSON对象，填写接口方确认的List业务参数 |

先通过本机安全环境变量/IDE秘密配置注入凭据，不把真实值写进代码、测试快照或提交。
用例在没有WUYING_AUTH_CODE时，读取ECD_QUANXI_AK/ECD_QUANXI_SK，
调用现有GetAuthCode(EndUserId, TokenType=LoginToken)取得authCode，不指定额外Policy、不自动创建用户。
TokenType不可省略：实际验证省略时GetStsToken返回StsToken而非LoginToken，无法进入SDK的刷新链路。
随后通过Client.create({authCode}, {clientId})初始化，仍使用当前SDK的旧鉴权地址；
若该登录环境不同，先确认登录服务配置，不能凭Runtime地址推断鉴权地址。

指定的两个AK/SK环境变量已存在，后续已使用指定用户完成旧GetAuthCode及Agent列表联调（见下节）。
Get已收到发布POP配置并执行真实请求，返回Runtime.NotFound，未取得成功Payload；List尚未调用。不能将接口可达认定为业务验证通过。
签名与环境变量接线测试使用虚拟凭据；真实AK/SK只在WUYING_RUNTIME_LIVE=1且配置齐全时读取使用。

本地验证记录：authCode→List/Get HTTP及POP Agent/模型装配测试通过；真实用例默认跳过。历史真实Get失败记录见下节。

## 尚需确认

List完整协议、错误码语义、agent.list/agent.models的真实Payload与动态枚举仍待确认。
Get已按POP发布配置确认Action和版本，上海入口实测可达；不请求POP配置里的内网backendService URL。

## 旧Agent列表真实联调

用例：tests/legacy-agent.live.test.ts；设置WUYING_LEGACY_AGENT_LIVE=1、WUYING_END_USER_ID后运行
`npm run test:agents-old-live`。ClientId默认sdk-client，AK/SK仍从指定环境变量读取。
仅执行GetAuthCode→GetStsToken→RefreshLoginToken→ListAgentsOld，不创建用户、会话或修改资源。

本轮已实际跑通：ListAgentInstances HTTP 200，Data为数组且长度为0，SDK返回total=0、agents=[]。
后续旧在线状态补充调用ConsumerUserGetExtToken返回User.NotExist，旧Manager按原逻辑降级，未影响列表返回。
结果仅说明当前登录账号、目标用户、CloudDesktop过滤及默认服务地址下的可见列表为空，不推断其他环境。

测试辅助修正：GetAuthCode显式传TokenType=LoginToken；旧Retryer的maxRetries实际为总尝试次数，测试设为1以保证只请求一次，不能设为0。未改动SDK业务查询实现。
