package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.model.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.BiFunction;

/** Per-call system-template selection; the cloud service owns the default office network. */
final class DefaultDesktopCreate {
    static CompletionStage<CreateDesktopsRequest> resolve(CreateDesktopsRequest input,
            BiFunction<String, Map<String,String>, CompletionStage<Map<String,Object>>> read) {
        CreateDesktopsRequest r=new CreateDesktopsRequest();
        if(input!=null) {
            r.regionId=input.regionId;r.officeSiteId=input.officeSiteId;r.bundleId=input.bundleId;
            r.policyGroupId=input.policyGroupId;r.desktopName=input.desktopName;r.amount=input.amount;
            r.endUserIds=input.endUserIds==null?null:new ArrayList<>(input.endUserIds);
            r.userAssignMode=input.userAssignMode;r.chargeType=input.chargeType;r.period=input.period;
            r.periodUnit=input.periodUnit;r.autoPay=input.autoPay;r.autoRenew=input.autoRenew;
        }
        if(r.regionId==null)r.regionId="cn-shanghai";
        if(r.officeSiteId==null)r.officeSiteId="default";
        if(!r.regionId.matches("[a-z0-9-]+")||r.officeSiteId.trim().isEmpty()||r.bundleId!=null&&r.bundleId.trim().isEmpty())
            return failed("INVALID_ARGUMENT");
        if(r.bundleId!=null)return CompletableFuture.completedFuture(r);
        return page(r,read,"",new HashSet<>(),new ArrayList<>(),0);
    }
    private static <T> CompletionStage<T> failed(String code) {
        CompletableFuture<T> future=new CompletableFuture<>();future.completeExceptionally(new BusinessException(code,"not_started"));return future;
    }
    private static boolean number(Object v,double expected){return v instanceof Number&&((Number)v).doubleValue()==expected;}
    private static CompletionStage<CreateDesktopsRequest> page(CreateDesktopsRequest r,
            BiFunction<String,Map<String,String>,CompletionStage<Map<String,Object>>> read,String token,
            Set<String> seen,List<Map<?,?>> matches,int count) {
        if(count>=100)return failed("CONFLICT");
        Map<String,String> params=new LinkedHashMap<>();
        params.put("RegionId",r.regionId);params.put("BundleType","SYSTEM");params.put("CpuCount","4");params.put("MemorySize","8");
        params.put("OsType","Windows");params.put("ProtocolType","ASP");params.put("CheckStock","true");params.put("MaxResults","100");
        if(!token.isEmpty())params.put("NextToken",token);
        return read.apply(r.regionId,params).thenCompose(reply->{
            Object rows=reply.get("Bundles"),next=reply.get("NextToken");
            if(!(rows instanceof List)||next!=null&&!(next instanceof String))return failed("PROTOCOL_ERROR");
            for(Object row:(List<?>)rows) {
                if(!(row instanceof Map))return failed("PROTOCOL_ERROR");
                Map<?,?> b=(Map<?,?>)row;
                Object raw=b.get("DesktopTypeAttribute");if(!(raw instanceof Map))continue;Map<?,?> attr=(Map<?,?>)raw;
                Object platform=b.get("Platform");
                String image=platform instanceof String&&!((String)platform).trim().isEmpty()?(String)platform:String.valueOf(b.get("ImageName"));
                if(b.get("BundleId") instanceof String&&!((String)b.get("BundleId")).trim().isEmpty()
                    &&"SYSTEM".equals(b.get("BundleType"))&&"Windows".equals(b.get("OsType"))&&"ASP".equals(b.get("ProtocolType"))
                    &&"Available".equals(b.get("ImageStatus"))&&"Sufficient".equals(b.get("StockState"))
                    &&number(attr.get("CpuCount"),4)&&number(attr.get("MemorySize"),8192)
                    &&(attr.get("GpuCount")==null||number(attr.get("GpuCount"),0))&&java.util.regex.Pattern.compile("windows\\s*server\\s*2025",java.util.regex.Pattern.CASE_INSENSITIVE).matcher(image).find()) matches.add(b);
            }
            String cursor=next==null?"":(String)next;
            if(!cursor.isEmpty()){
                if(!seen.add(cursor))return failed("PROTOCOL_ERROR");
                return page(r,read,cursor,seen,matches,count+1);
            }
            if(matches.isEmpty())return failed("UNSUPPORTED");
            matches.sort((a,b)->{
                int language=Boolean.compare("zh-CN".equals(b.get("Language")),"zh-CN".equals(a.get("Language")));
                return language!=0?language:((String)a.get("BundleId")).compareTo((String)b.get("BundleId"));
            });
            r.bundleId=(String)matches.get(0).get("BundleId");
            if(r.amount==null)r.amount=1;
            if(r.policyGroupId==null)r.policyGroupId="system-all-enabled-policy";
            return CompletableFuture.completedFuture(r);
        });
    }
}
