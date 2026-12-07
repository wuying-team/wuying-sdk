/** Run on a trusted Node server: npx tsx examples/provision-desktop.ts. Creates billable resources. */
import { Client } from '@wuying-team/wuying-sdk';

function required(name: string): string {
    const value=process.env[name]; if(!value?.trim())throw new Error(`Missing ${name}`); return value;
}
async function main() {
    const regionId=process.env.WUYING_REGION_ID || 'cn-shanghai', endUserId=required('WUYING_END_USER_ID');
    const admin=Client.create({accessKeyID:required('ALIBABA_CLOUD_ACCESS_KEY_ID'),accessKeySecret:required('ALIBABA_CLOUD_ACCESS_KEY_SECRET')});
    let user:Client|undefined;
    try {
        const created=await admin.create({timeout:30000},{
            regionId,officeSiteId:process.env.WUYING_OFFICE_SITE_ID,bundleId:process.env.WUYING_BUNDLE_ID,
            endUserIds:[endUserId],amount:1,chargeType:'PostPaid',
        });
        // Persist these non-secret recovery coordinates before waiting. Never repeat create to resume.
        console.log({desktopIds:created.desktopIds,requestId:created.requestId,orderId:created.orderId});
        await admin.wait({timeout:600000},{regionId,desktopIds:created.desktopIds});
        const ticket=await admin.getAuthCode({timeout:30000},{endUserId});
        // Login region belongs to the authentication service, not the desktop region.
        user=Client.create({authCode:ticket.authCode});
        const cloud=await user.buildRuntimeManager({});
        const result=await cloud.listRuntimes({timeout:30000});
        console.log({runtimeCount:result.items.length});
        // Continue with user.buildAgentManager / buildConversationManager for an authorized online Runtime.
    } finally { await user?.close(); await admin.close(); }
}
main().catch(()=>{console.error('Provisioning stopped. Reconcile the saved desktop/order IDs before retrying.');process.exitCode=1;});
