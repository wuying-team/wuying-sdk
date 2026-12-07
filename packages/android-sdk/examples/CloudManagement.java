package com.aliyun.wuying.examples;

import com.aliyun.wuying.sdk.Client;
import com.aliyun.wuying.sdk.Methods;
import org.json.JSONArray;
import org.json.JSONObject;

/** Cloud control-plane IDs come from the cloud service, independently of IM conversations. */
public final class CloudManagement {
    private final Client client;
    public CloudManagement(Client client) { this.client = client; }
    public Client.Request installedSkills(String cloudIdentityId, Client.Listener listener) throws Exception {
        return client.request(Methods.skillListInstalledSkills, new JSONObject().put("runtimeId", cloudIdentityId), listener);
    }
    public Client.Request installSkills(String cloudIdentityId, String[] skillIds, String provider, String platform, Client.Listener listener) throws Exception {
        return client.request(Methods.skillEntInstallSkills, new JSONObject().put("runtimeId", cloudIdentityId)
            .put("skillIds", new JSONArray(skillIds)).put("agentProvider", provider).put("agentPlatform", platform), listener);
    }
    public Client.Request runtimes(Client.Listener listener) throws Exception {
        return client.request(Methods.runtimeListRuntimes, new JSONObject(), listener);
    }
    public Client.Request sceneUrls(String desktopId, String regionId, Client.Listener listener) throws Exception {
        return client.request(Methods.runtimeGenerateSceneUrl, new JSONObject().put("desktopId", desktopId).put("regionId", regionId), listener);
    }
    public Client.Request creditPackages(String billingAgentType, String[] billingAgentIds, Client.Listener listener) throws Exception {
        // Omitted fillAgent defaults to true in CreditManager. Explicit false is also supported.
        return client.request(Methods.creditDescribeCreditPackageAgents, new JSONObject().put("agentType", billingAgentType)
            .put("agentIds", new JSONArray(billingAgentIds)), listener);
    }
    public Client.Request creditUsage(String[] billingAgentIds, Client.Listener listener) throws Exception {
        return client.request(Methods.creditDescribeCreditUsageInfo, new JSONObject().put("usageType", "Agent")
            .put("agentIds", new JSONArray(billingAgentIds)), listener);
    }
}
