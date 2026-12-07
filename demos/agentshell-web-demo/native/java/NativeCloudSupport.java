package com.aliyun.wuying.sdk.internal.business;

import static com.aliyun.wuying.sdk.internal.business.Values.*;

import com.aliyun.wuying.sdk.CallContext;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import com.fasterxml.jackson.databind.*;
import com.fasterxml.jackson.databind.node.*;
import java.io.*;
import java.net.URI;
import java.util.*;

public final class NativeCloudSupport {
  private static JsonNode routes() {
    try (InputStream in =
        NativeCloudSupport.class.getResourceAsStream("/native-cloud-routes.json")) {
      if (in == null) throw error("UNSUPPORTED");
      ByteArrayOutputStream out = new ByteArrayOutputStream();
      byte[] b = new byte[4096];
      int n;
      while ((n = in.read(b)) != -1) out.write(b, 0, n);
      return Json.parse(out.toByteArray());
    } catch (IOException e) {
      throw error("UNSUPPORTED");
    }
  }

  private static void response(JsonNode value, int depth) {
    if (depth > 32) throw error("PROTOCOL_ERROR");
    if (value.isObject())
      value
          .fields()
          .forEachRemaining(
              e -> {
                if (e.getKey()
                    .matches(
                        "(?i)(LoginToken|SessionToken|SessionId|AccessKeyId|AccessKeySecret|SecurityToken|Authorization|OssStsToken|StsToken|SignedUrl|DownloadUrl|UploadUrl|OssUrl)"))
                  throw error("PROTOCOL_ERROR");
                response(e.getValue(), depth + 1);
              });
    else if (value.isArray()) for (JsonNode child : value) response(child, depth + 1);
  }

  public static JsonNode call(BusinessService s, CallContext c, JsonNode r) {
    String action = text(r, "action"), region = text(r, "region");
    JsonNode route = routes().path(action);
    if (route.isMissingNode()) throw error("UNSUPPORTED");
    if (!region.isEmpty() && !region.matches("[a-z][a-z0-9-]{0,62}")
        || route.path("regional").asBoolean() && region.isEmpty()) throw error("INVALID_ARGUMENT");
    JsonNode raw = r.has("params") ? r.path("params") : Json.object();
    if (!raw.isObject() || raw.size() > 256) throw error("INVALID_ARGUMENT");
    Map<String, String> params = new LinkedHashMap<>();
    raw.fields()
        .forEachRemaining(
            e -> {
              String key = e.getKey();
              JsonNode v = e.getValue();
              if (!key.matches("[A-Za-z][A-Za-z0-9_.]{0,127}")
                  || key.matches(
                      "(?i)(LoginToken|SessionToken|SessionId|LoginRegionId|AccessKeyId|AccessKeySecret|SecurityToken|Signature|SignatureMethod|SignatureVersion|SignatureNonce|Timestamp|Format|Action)")
                  || !v.isTextual() && !v.isNumber() && !v.isBoolean())
                throw error("INVALID_ARGUMENT");
              params.put(key, v.asText());
            });
    if (params.containsKey("RequireExplicitDesktop")) {
      if (!action.equals("ListInstalledSkills")
          || !params.get("RequireExplicitDesktop").equals("true")
          || !params.containsKey("DesktopId")
          || params.get("DesktopId").trim().isEmpty()) throw error("INVALID_ARGUMENT");
      params.remove("RequireExplicitDesktop");
    }
    if (Json.bytes(params).length > 128 * 1024) throw error("INVALID_ARGUMENT");
    URI endpoint =
        route.path("product").asText().equals("appstream-center")
            ? s.config.getAppStreamEndpoint()
            : route.path("regional").asBoolean()
                ? URI.create("https://ecd." + region + ".aliyuncs.com")
                : route.path("sales").asBoolean()
                    ? s.config.getSalesEndpoint()
                    : s.config.getSkillEndpoint();
    JsonNode body =
        new CloudService(s).call(c, endpoint, action, route.path("version").asText(), params);
    response(body, 0);
    return object("statusCode", 200, "body", body);
  }

  public static JsonNode list(BusinessService s, CallContext c, JsonNode r) {
    Map<String, String> p = new LinkedHashMap<>();
    r.fields()
        .forEachRemaining(
            e -> {
              String k = e.getKey();
              JsonNode v = e.getValue();
              if (Arrays.asList("agentPlatform", "pageNumber", "pageSize", "nextToken").contains(k))
                p.put(Character.toUpperCase(k.charAt(0)) + k.substring(1), v.asText());
              else if (k.equals("runtimeTypeList") || k.equals("agentProviderList")) {
                if (!v.isArray() || v.size() > 32) throw error("INVALID_ARGUMENT");
                int i = 0;
                for (JsonNode item : v) {
                  if (!item.isTextual() || item.asText().length() > 256)
                    throw error("INVALID_ARGUMENT");
                  p.put(
                      Character.toUpperCase(k.charAt(0)) + k.substring(1) + "." + (++i),
                      item.asText());
                }
              } else throw error("INVALID_ARGUMENT");
            });
    JsonNode body = new CloudService(s).app(c, "ListAgentInstances", p);
    JsonNode rows = body.has("Data") ? body.get("Data") : body.get("AgentInstanceList");
    if (rows == null || !rows.isArray() || rows.size() > 500) throw error("PROTOCOL_ERROR");
    ArrayNode instances = Json.array();
    for (JsonNode row : rows) {
      ObjectNode out = Json.object();
      for (String key :
          Arrays.asList(
              "AgentInstanceId",
              "AgentInstanceName",
              "RuntimeId",
              "AgentImId",
              "RegionId",
              "RuntimeType",
              "AgentProvider",
              "AgentPlatform",
              "InstanceGroupId",
              "InstanceGroupName",
              "AgentInstanceStatus",
              "Status",
              "Description",
              "LastLaunchTime",
              "CreateTime",
              "ShowExpireTime"))
        if (row.hasNonNull(key))
          out.set(Character.toLowerCase(key.charAt(0)) + key.substring(1), row.get(key));
      if (row.hasNonNull("AliUid")) out.put("aliUid", row.path("AliUid").asText());
      for (String[] group :
          new String[][] {
            {
              "RuntimeResourceInfo",
              "ResourceId ResourceStatus FotaVersion ResourceName LocalDeviceName"
            },
            {"DisplayInfo", "AvatarUrl BackgroundImageUrl BackgroundLogoImageUrl BannerImageUrl"},
            {"TemplateInfo", "TemplateId TemplateName"}
          })
        if (row.path(group[0]).isObject()) {
          ObjectNode nested = Json.object();
          for (String key : group[1].split(" "))
            if (row.path(group[0]).hasNonNull(key))
              nested.set(
                  Character.toLowerCase(key.charAt(0)) + key.substring(1),
                  row.path(group[0]).get(key));
          out.set(Character.toLowerCase(group[0].charAt(0)) + group[0].substring(1), nested);
        }
      instances.add(out);
    }
    JsonNode count = body.has("Count") ? body.get("Count") : body.get("TotalCount");
    if (count == null || !count.isIntegralNumber() || count.asLong() < rows.size())
      throw error("PROTOCOL_ERROR");
    ObjectNode out = object("count", count, "agentInstances", instances);
    for (String key :
        Arrays.asList("RequestId", "NextToken", "PageNumber", "PageSize", "MaxResults"))
      if (body.has(key))
        out.set(Character.toLowerCase(key.charAt(0)) + key.substring(1), body.get(key));
    return out;
  }
}
