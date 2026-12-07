package com.aliyun.wuying.sdk.manager;
import com.aliyun.wuying.sdk.model.*;
import com.aliyun.wuying.sdk.internal.protocol.Json;
import java.util.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.concurrent.CompletionStage;
import java.util.function.BiFunction;

final class ListPagination {
    private final String owner = UUID.randomUUID().toString();
    static int limit(ListOptions o) { int n=o==null||o.limit==0?50:o.limit; if(n<1||n>100||o!=null&&o.cursor!=null&&o.cursor.length()>16384) throw error("INVALID_ARGUMENT");return n; }
    static ListOptions copy(ListOptions o) {ListOptions c=new ListOptions();if(o!=null){c.limit=o.limit;c.cursor=o.cursor;}limit(c);return c;}
    private static BusinessException error(String code){return new BusinessException(code,"not_started");}
    private static String hash(Object v){try{byte[] b=MessageDigest.getInstance("SHA-256").digest(Json.tree(v).toString().getBytes(StandardCharsets.UTF_8));return Base64.getUrlEncoder().withoutPadding().encodeToString(b);}catch(Exception e){throw error("PROTOCOL_ERROR");}}
    private String scope(String method,Object req){return owner+":"+method+":"+hash(req);}
    public static class Cursor {public int version;public String scope;public String kind;public String revision;public int offset;public int size;public long total;}
    private Cursor cursor(ListOptions o,String scope,String kind){if(o.cursor==null)return new Cursor();if(o.cursor.isEmpty())throw error("INVALID_ARGUMENT");try{Cursor c=Json.convert(Json.parse(Base64.getUrlDecoder().decode(o.cursor)),Cursor.class);if(c.version!=1||!scope.equals(c.scope)||!kind.equals(c.kind))throw error("INVALID_ARGUMENT");return c;}catch(Exception e){throw error("INVALID_ARGUMENT");}}
    private String encode(Cursor c){c.version=1;return Base64.getUrlEncoder().withoutPadding().encodeToString(Json.tree(c).toString().getBytes(StandardCharsets.UTF_8));}
    <T> Page<T> page(String method,Object req,ListOptions options,List<T> values){ListOptions o=copy(options);int n=limit(o);String scope=scope(method,req),revision=hash(values);Cursor c=cursor(o,scope,"local");if(o.cursor!=null&&!revision.equals(c.revision))throw error("CURSOR_EXPIRED");if(c.offset<0||c.offset>values.size())throw error("INVALID_ARGUMENT");int end=Math.min(values.size(),c.offset+n);Page<T> p=new Page<>();p.items.addAll(values.subList(c.offset,end));if(end<values.size()){c.scope=scope;c.kind="local";c.revision=revision;c.offset=end;p.nextCursor=encode(c);}return p;}
    <T> Page<T> snapshot(String method,Object req,ListOptions o,Snapshot<List<T>> v){Page<T> p=page(method,req,o,v.data);p.projection=v.projection;return p;}
    static <T,P extends Page<T>> P metadata(Page<T> page,P target){target.items=page.items;target.nextCursor=page.nextCursor;target.projection=page.projection;return target;}
    static final class Numbered<T>{final List<T> items;final long total;Numbered(List<T> items,long total){this.items=items;this.total=total;}}
    <T> CompletionStage<Page<T>> numbered(String method,Object request,ListOptions options,BiFunction<Integer,Integer,CompletionStage<Numbered<T>>> fetch){ListOptions o=copy(options);int size=limit(o);String scope=scope(method,request);Cursor c=cursor(o,scope,"numbered");int page=o.cursor==null?1:c.offset;if(page<1||o.cursor!=null&&c.size!=size)throw error("INVALID_ARGUMENT");return fetch.apply(page,size).thenApply(v->{if(v.total<0||v.items.size()>size)throw error("PROTOCOL_ERROR");if(o.cursor!=null&&c.total!=v.total)throw error("CURSOR_EXPIRED");long offset=(long)(page-1)*size;if(offset+v.items.size()<v.total&&v.items.size()!=size)throw error("UNSUPPORTED");Page<T> result=new Page<>();result.items.addAll(v.items);if(offset+v.items.size()<v.total){c.scope=scope;c.kind="numbered";c.size=size;c.total=v.total;c.offset=page+1;result.nextCursor=encode(c);}return result;});}
}
