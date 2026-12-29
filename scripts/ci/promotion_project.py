"""Reviewed repository binding for the team promotion protocol, not dispatch inputs."""

INTERNAL_REPOSITORY = "ytz/wuying-sdk"
REPOSITORY = "wuying-team/wuying-sdk"
ACTOR_VARIABLE = "WUYING_SDK_PROMOTION_ACTOR"
MAINTENANCE_ACTOR = "wuying-sdk-promotion[bot]"  # None for shared-only repositories.
DISPATCH_EVENT = "wuying-sdk-promotion"
CERTIFICATION_ARTIFACT = "wuying-sdk-certification"


def authorized_request(trigger, commit, expected, agent_approved):
    return (expected == commit and
            ((trigger == 'MANUAL' and (agent_approved is False or agent_approved == 'false')) or
             (trigger == 'AGENT' and (agent_approved is True or agent_approved == 'true'))))


def verify_certificate(cert, *, root, commit, tree, statuses, now):
    """SDK-specific gates. Other projects must supply their own full verifier."""
    import cicd_v2 as ci

    old_root = ci.ROOT
    ci.ROOT = root
    try:
        ci.validate_certification(cert, source_commit=commit, source_tree=tree, now=now,
                                  toolchain_lock=root / ".ci/toolchains/toolchain-lock.json")
    finally:
        ci.ROOT = old_root
    if cert.get("scope", "full") == "full":
        ci.require(statuses.get("java-sdk-check-11") == "SUCCESS", "Java 11 检查未通过")
