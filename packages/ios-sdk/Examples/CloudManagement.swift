import Foundation
import WuyingSDK

// Cloud service IDs must not be inferred from IM Runtime/Conversation IDs.
final class CloudManagement {
    private let client: Client
    init(client: Client) { self.client = client }
    func installedSkills(cloudIdentityId: String, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        try client.request(method: Methods.skillListInstalledSkills, request: ["runtimeId": cloudIdentityId], onEvent: onEvent)
    }
    func installSkills(cloudIdentityId: String, skillIds: [String], provider: String, platform: String, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        try client.request(method: Methods.skillEntInstallSkills, request: ["runtimeId": cloudIdentityId, "skillIds": skillIds,
            "agentProvider": provider, "agentPlatform": platform], onEvent: onEvent)
    }
    func runtimes(onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        try client.request(method: Methods.runtimeListRuntimes, onEvent: onEvent)
    }
    func sceneUrls(desktopId: String, regionId: String, onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        try client.request(method: Methods.runtimeGenerateSceneUrl, request: ["desktopId": desktopId, "regionId": regionId], onEvent: onEvent)
    }
    func creditPackages(billingAgentType: String, billingAgentIds: [String], onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        // Omitted fillAgent defaults to true in CreditManager; false is preserved if supplied.
        try client.request(method: Methods.creditDescribeCreditPackageAgents, request: ["agentType": billingAgentType, "agentIds": billingAgentIds], onEvent: onEvent)
    }
    func creditUsage(billingAgentIds: [String], onEvent: @escaping (SDKEvent) -> Void) throws -> Request {
        try client.request(method: Methods.creditDescribeCreditUsageInfo, request: ["usageType": "Agent", "agentIds": billingAgentIds], onEvent: onEvent)
    }
}
