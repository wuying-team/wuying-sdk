package com.aliyun.wuying.sdk.manager;
import com.aliyun.wuying.sdk.model.*;
import org.junit.jupiter.api.Test;
import java.lang.reflect.Method;
import static org.junit.jupiter.api.Assertions.*;
class PublicNamesTest {
 @Test void unusedRuntimeMetadataUpdateIsRemoved() {
  for(Method method:RuntimeManager.class.getMethods()) assertNotEquals("updateAgentInstance",method.getName());
  assertThrows(ClassNotFoundException.class,()->Class.forName("com.aliyun.wuying.sdk.model.UpdateAgentInstanceRequest"));
 }

 @Test void canonicalNamesHaveNoCompatibilityAliases()throws Exception{
  for(Class<?> owner:new Class<?>[]{AgentManager.class,ConversationManager.class,AttachmentManager.class,RuntimeManager.class})for(Method method:owner.getMethods()){assertFalse(method.getName().startsWith("observe"),method.toString());assertFalse(method.getName().contains("Summary"),method.toString());}
  for(String removed:new String[]{"AgentSummary","ModelSummary","GroupSummary","Observer","RuntimeCommandObserver","ObserveCommandRequest"})assertThrows(ClassNotFoundException.class,()->Class.forName("com.aliyun.wuying.sdk.model."+removed));
  assertNotNull(Agent.class.getField("agentId"));assertNotNull(Model.class.getField("modelId"));assertNotNull(Group.class.getField("groupId"));
  assertThrows(NoSuchFieldException.class,()->Agent.class.getField("id"));
 }
}
