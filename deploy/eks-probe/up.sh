#!/usr/bin/env bash
# Creates the cluster stack (cluster.yaml), and only when all three deletes of
# schedule.sh are booked and still five hours away. About $0.31 an hour.
#
#   deploy/eks-probe/up.sh <AWS account number> <this computer's public IPv4>/32 [m7i-flex.large|r8i-flex.large]
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

account="${1:?the number of the AWS account to use}"
api_from="${2:?the address the cluster API answers, as <IPv4>/32}"
node_type="${3:-m7i-flex.large}"

confirm "$account" "This starts an EKS cluster and two ${node_type} nodes in ${AWS_REGION}. They cost money until down.sh, or a schedule, deletes them."

for hours in "${DELETE_HOURS[@]}"; do
  name="${STACK}-delete-${hours}h"
  if ! booked="$(aws scheduler get-schedule --name "$name" --output json)" ||
    ! jq -e --arg stack "$STACK" --argjson from "$((5 * 3600))" '
      .State == "ENABLED"
      and .ScheduleExpressionTimezone == "UTC"
      and .Target.Arn == "arn:aws:scheduler:::aws-sdk:cloudformation:deleteStack"
      and (.Target.Input | fromjson | .StackName) == $stack
      and (.ScheduleExpression | strptime("at(%Y-%m-%dT%H:%M:%S)") | mktime) > now + $from
    ' <<<"$booked" >/dev/null; then
    echo "The delete ${name} is not booked, or is less than five hours away. No stack was created: run schedule.sh (after down.sh, if an earlier run left its schedules)." >&2
    exit 1
  fi
done

# Running On-Demand Standard instances, in vCPU. The two nodes take four.
quota="$(aws service-quotas get-service-quota --service-code ec2 --quota-code L-1216C47A \
  --query Quota.Value --output text)"
if ! jq -ne --argjson quota "$quota" '$quota >= 4' >/dev/null; then
  echo "The account may run ${quota} vCPU, and the nodes need 4. No stack was created." >&2
  exit 1
fi

aws cloudformation create-stack --stack-name "$STACK" --role-arn "$(setup_output StackRoleArn)" \
  --template-body "file://$(dirname "$0")/cluster.yaml" \
  --parameters "ParameterKey=ApiFrom,ParameterValue=${api_from}" "ParameterKey=NodeType,ParameterValue=${node_type}" \
  --tags Key=werft-probe,Value=eks-isolation >/dev/null
echo "Creating ${STACK}; it takes 15 to 20 minutes."
if ! aws cloudformation wait stack-create-complete --stack-name "$STACK"; then
  aws cloudformation describe-stack-events --stack-name "$STACK" --output text \
    --query "StackEvents[?contains(ResourceStatus, 'FAILED')].[LogicalResourceId,ResourceStatusReason]" >&2
  echo "The stack did not come up. Run down.sh now." >&2
  exit 1
fi
echo "Up. Next: OUT_DIR=<dir> measure.sh ${account}, then down.sh ${account}."
