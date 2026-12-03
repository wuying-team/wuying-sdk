package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.model.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;

class DefaultDesktopCreateTest {
    private static Map<String,Object> bundle(String id,String platform,String language){
        Map<String,Object> b=new LinkedHashMap<>();
        b.put("BundleId",id);b.put("BundleType","SYSTEM");b.put("OsType","Windows");b.put("ProtocolType","ASP");
        b.put("Platform",platform);b.put("ImageName","Windows Server 2025");b.put("ImageStatus","Available");b.put("StockState","Sufficient");b.put("Language",language);
        Map<String,Object> attrs=new LinkedHashMap<>();attrs.put("CpuCount",4);attrs.put("MemorySize",8192);attrs.put("GpuCount",0);b.put("DesktopTypeAttribute",attrs);return b;
    }
    private static Map<String,Object> reply(List<?> rows,String next){Map<String,Object> value=new LinkedHashMap<>();value.put("Bundles",rows);if(next!=null)value.put("NextToken",next);return value;}
    @Test void selectsExactDefaultAcrossPagesWithoutMutatingInput() throws Exception {
        CreateDesktopsRequest input=new CreateDesktopsRequest();input.endUserIds=Collections.singletonList("user");
        List<Map<String,String>> queries=new ArrayList<>();
        CreateDesktopsRequest r=DefaultDesktopCreate.resolve(input,(region,params)->{
            queries.add(params);assertEquals("cn-shanghai",region);assertEquals("4",params.get("CpuCount"));assertEquals("8",params.get("MemorySize"));
            return CompletableFuture.completedFuture(params.containsKey("NextToken")?
                reply(Arrays.asList(bundle("z","Windows Server 2025","zh-CN"),bundle("a","Windows Server 2025","zh-CN")),null):
                reply(Collections.singletonList(bundle("english","Windows Server 2025","en-US")),"next"));
        }).toCompletableFuture().get(3,TimeUnit.SECONDS);
        assertEquals("default",r.officeSiteId);assertEquals("a",r.bundleId);assertEquals(1,r.amount);assertEquals(2,queries.size());assertNull(input.regionId);assertNull(input.bundleId);
    }
    @Test void explicitTemplateDoesNotNeedCatalogRead() throws Exception {
        CreateDesktopsRequest input=new CreateDesktopsRequest();input.regionId="cn-hangzhou";input.officeSiteId="custom-office";input.bundleId="custom-template";
        CreateDesktopsRequest r=DefaultDesktopCreate.resolve(input,(region,params)->{throw new AssertionError("unexpected catalog read");}).toCompletableFuture().get();
        assertEquals("custom-office",r.officeSiteId);assertEquals("custom-template",r.bundleId);
    }
    @Test void doesNotSubstituteAnotherOSOrAcceptLoopingCursors(){
        for(boolean loop:new boolean[]{false,true}) {
            ExecutionException e=assertThrows(ExecutionException.class,()->DefaultDesktopCreate.resolve(null,(region,params)->
                CompletableFuture.completedFuture(reply(Collections.singletonList(bundle("old","Windows Server 2022","zh-CN")),loop?"repeat":null))).toCompletableFuture().get(3,TimeUnit.SECONDS));
            assertEquals(loop?"PROTOCOL_ERROR":"UNSUPPORTED",((BusinessException)e.getCause()).getCode());
        }
    }
}
