package com.aliyun.wuying.sdk;

import com.aliyun.wuying.sdk.model.*;
import java.net.URI;
import java.util.*;
import java.util.concurrent.*;

/** Pure method/version/field mapping shared by both authentication modes. */
final class DesktopOperations {
    private static final Map<String,String> ACTIONS;
    static {
        Map<String,String> actions=new HashMap<>();
        actions.put("start","StartDesktops"); actions.put("stop","StopDesktops");
        actions.put("reboot","RebootDesktops"); actions.put("reset","RebuildDesktops"); actions.put("delete","DeleteDesktops");
        ACTIONS=Collections.unmodifiableMap(actions);
    }
    static final class Call {
        final String action,version,region;
        final Map<String,String> parameters;
        final List<String> ids;
        Call(String a,String v,String r,Map<String,String> p,List<String> i){action=a;version=v;region=r;parameters=p;ids=i;}
    }
    private static void require(boolean value){if(!value)throw new BusinessException("INVALID_ARGUMENT","not_started");}
    private static boolean present(String value){return value!=null&&!value.trim().isEmpty();}
    static Call prepare(String operation,DesktopOperationRequest r,boolean admin){
        require(ACTIONS.containsKey(operation));
        if(!admin&&"delete".equals(operation))throw new BusinessException("UNSUPPORTED","not_started");
        require(r!=null&&present(r.regionId)&&r.regionId.matches("[a-z0-9-]+")&&r.desktopIds!=null);
        List<String> ids=new ArrayList<>(r.desktopIds);
        require(!ids.isEmpty()&&ids.size()<=(admin&&!"reset".equals(operation)?100:20)&&new HashSet<>(ids).size()==ids.size());
        for(String id:ids)require(present(id));
        require(!admin||r.clientToken==null);
        require(r.stoppedMode==null||admin&&"stop".equals(operation));
        require(r.osUpdate==null||"stop".equals(operation)||"reboot".equals(operation));
        require(r.imageId==null||"reset".equals(operation));require(r.operateType==null||"reset".equals(operation));
        require(r.clientToken==null||present(r.clientToken)&&r.clientToken.matches("[\\x20-\\x7e]{1,64}"));
        require(r.stoppedMode==null||Arrays.asList("StopCharging","KeepCharging").contains(r.stoppedMode));
        require(r.imageId==null||present(r.imageId));
        require(!"reset".equals(operation)||admin||present(r.imageId));require(r.operateType==null||"replace".equals(r.operateType));
        Map<String,String> p=new LinkedHashMap<>();p.put("RegionId",r.regionId);
        for(int i=0;i<ids.size();i++)p.put("DesktopId."+(i+1),ids.get(i));
        put(p,"ClientToken",r.clientToken);put(p,"StoppedMode",r.stoppedMode);put(p,"OsUpdate",r.osUpdate);put(p,"ImageId",r.imageId);put(p,"OperateType",r.operateType);
        if(!admin&&!p.containsKey("ClientToken"))p.put("ClientToken",UUID.randomUUID().toString());
        return new Call(ACTIONS.get(operation),admin?"2020-09-30":"2020-10-02",r.regionId,p,ids);
    }
    private static void put(Map<String,String> p,String key,Object value){if(value!=null)p.put(key,value.toString());}
    static URI endpoint(URI configured,String region){
        if(configured.getHost().matches("ecd\\.[a-z0-9-]+\\.aliyuncs\\.com"))
            return URI.create(configured.toString().replaceFirst("ecd\\.[a-z0-9-]+\\.aliyuncs\\.com","ecd."+region+".aliyuncs.com"));
        return configured;
    }
    static DesktopOperationResponse receipt(Map<String,Object> value,String operation,List<String> ids){
        Object request=value.get("RequestId");
        if(!(request instanceof String)||!present((String)request))throw new BusinessException("PROTOCOL_ERROR","unknown");
        DesktopOperationResponse out=new DesktopOperationResponse();out.requestId=(String)request;
        if("reset".equals(operation)){
            Object rows=value.get("RebuildResults");
            if(!(rows instanceof List)||((List<?>)rows).size()!=ids.size())throw new BusinessException("PROTOCOL_ERROR","unknown");
            Set<String> seen=new HashSet<>();List<DesktopOperationItem> results=new ArrayList<>();
            for(Object raw:(List<?>)rows){
                if(!(raw instanceof Map))throw new BusinessException("PROTOCOL_ERROR","unknown");
                Object id=((Map<?,?>)raw).get("DesktopId"),code=((Map<?,?>)raw).get("Code");
                if(!(id instanceof String)||!ids.contains(id)||!seen.add((String)id)||!(code instanceof String)||!present((String)code))throw new BusinessException("PROTOCOL_ERROR","unknown");
                DesktopOperationItem item=new DesktopOperationItem();item.desktopId=(String)id;item.code=(String)code;item.accepted="Success".equals(code)||"success".equals(code);results.add(item);
            }
            out.results=Collections.unmodifiableList(results);
        }
        return out;
    }
    static <T> CompletionStage<T> outcome(CompletionStage<T> stage){
        return stage.handle((value,error)->{
            if(error==null)return value;Throwable cause=error;
            while(cause instanceof CompletionException&&cause.getCause()!=null)cause=cause.getCause();
            if(cause instanceof BusinessException){BusinessException failure=(BusinessException)cause;Integer status=failure.getHttpStatus();
                if(status!=null&&(status>=500||status==408||status>=300&&status<400))throw new BusinessException("OUTCOME_UNKNOWN","unknown",false,failure.getTraceId(),status,failure.getRemoteCode(),failure.getRequestId());
                throw failure;}
            throw new BusinessException("OUTCOME_UNKNOWN","unknown");
        });
    }
}
