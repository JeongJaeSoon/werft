#!/usr/bin/env bash
# Deletes the cluster stack and proves that nothing of it is left. Safe to run
# again, and to run after a schedule has already deleted the stack. The booked
# deletes go last, and only once nothing is left.
#
#   deploy/eks-probe/down.sh <AWS account number>
#
# Without this script: aws cloudformation delete-stack --stack-name werft-eks-probe --region us-west-2
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

account="${1:?the number of the AWS account to use}"

confirm "$account" "This deletes the stack ${STACK} in ${AWS_REGION}: the cluster, its nodes and their network."

# A worker Pod's own network interface (the strict round) would hold the VPC.
KUBECONFIG="$(mktemp)"
export KUBECONFIG
trap 'rm -f "$KUBECONFIG"' EXIT
if ! { aws eks update-kubeconfig --name "$STACK" >/dev/null &&
  kubectl delete pod --namespace werft-workers --all --timeout=120s; }; then
  echo "The worker Pods were not deleted first; going on, as the cluster may be gone." >&2
fi

for stack in "$STACK" "${STACK}-empty"; do
  aws cloudformation delete-stack --stack-name "$stack"
  aws cloudformation wait stack-delete-complete --stack-name "$stack" ||
    echo "The delete of ${stack} did not finish; the list below says what is left." >&2
done

# --- nothing left ----------------------------------------------------------

OURS="Name=tag:werft-probe,Values=eks-isolation"
failed=0
none() { # none <what> <command that prints what is left...>: a question that fails counts as something left
  local what=$1 left
  shift
  if ! left="$("$@")"; then
    echo "FAIL  ${what}: could not be asked"
    failed=1
  elif [ -n "$left" ]; then
    printf 'FAIL  %s: %s\n' "$what" "${left//[$'\t\n']/ }"
    failed=1
  else
    echo "none  ${what}"
  fi
}
ec2() { # ec2 <describe-...> <query> <filter...>
  local call=$1 query=$2
  shift 2
  aws ec2 "$call" --output text --query "$query" --filters "$@"
}
load_balancers() {
  local arns arn
  arns="$(aws elbv2 describe-load-balancers --output text --query 'LoadBalancers[].LoadBalancerArn')" || return
  for arn in $arns; do
    aws elbv2 describe-tags --resource-arns "$arn" --output text \
      --query "TagDescriptions[?Tags[?Key=='werft-probe' || Key=='kubernetes.io/cluster/${STACK}']].ResourceArn" || return
  done
}
# The tag index still lists what is already deleted, so a kind asked about
# below is left to its own line. Any other kind is ours and unaccounted for.
other_tagged() {
  local arns
  arns="$(aws resourcegroupstaggingapi get-resources --tag-filters Key=werft-probe,Values=eks-isolation \
    --output text --query 'ResourceTagMappingList[].ResourceARN')" || return
  tr '\t' '\n' <<<"$arns" |
    awk 'NF && !/:(vpc|subnet|route-table|internet-gateway|security-group|security-group-rule|launch-template|instance|volume|network-interface|elastic-ip|natgateway|loadbalancer|cluster|addon|access-entry|stack)\//'
}

none "stack" stacks_left "$STACK"
none "empty stack" stacks_left "${STACK}-empty"
none "cluster" aws eks list-clusters --output text --query "clusters[?@=='${STACK}']"
none "instances" ec2 describe-instances 'Reservations[].Instances[].[InstanceId,State.Name]' "$OURS" \
  Name=instance-state-name,Values=pending,running,shutting-down,stopping,stopped
none "volumes" ec2 describe-volumes 'Volumes[].VolumeId' "$OURS"
none "network interfaces" ec2 describe-network-interfaces 'NetworkInterfaces[].NetworkInterfaceId' "$OURS"
none "network interfaces the CNI made" ec2 describe-network-interfaces 'NetworkInterfaces[].NetworkInterfaceId' \
  "Name=tag:cluster.k8s.amazonaws.com/name,Values=${STACK}"
none "public addresses" ec2 describe-addresses 'Addresses[].AllocationId' "$OURS"
none "NAT gateways" aws ec2 describe-nat-gateways --output text --query 'NatGateways[].NatGatewayId' \
  --filter "$OURS" Name=state,Values=pending,available,deleting,failed
none "load balancers" load_balancers
none "VPCs" ec2 describe-vpcs 'Vpcs[].VpcId' "$OURS"
none "subnets" ec2 describe-subnets 'Subnets[].SubnetId' "$OURS"
none "route tables" ec2 describe-route-tables 'RouteTables[].RouteTableId' "$OURS"
none "internet gateways" ec2 describe-internet-gateways 'InternetGateways[].InternetGatewayId' "$OURS"
none "security groups" ec2 describe-security-groups 'SecurityGroups[].GroupId' "$OURS"
none "launch templates" ec2 describe-launch-templates 'LaunchTemplates[].LaunchTemplateId' "$OURS"
none "anything else with our tag" other_tagged

if [ "$failed" -ne 0 ]; then
  echo "Something may be left and may cost money. The booked deletes stay. Run this again." >&2
  exit 1
fi

# One that is not there is an error; the list right after is what counts.
aws scheduler delete-schedule --name "${STACK}-try" 2>/dev/null || true
for hours in "${DELETE_HOURS[@]}"; do
  aws scheduler delete-schedule --name "${STACK}-delete-${hours}h" 2>/dev/null || true
done
none "schedules" aws scheduler list-schedules --name-prefix "$STACK" --output text --query 'Schedules[].Name'
[ "$failed" -eq 0 ] || exit 1
echo "Nothing is left. Look at the account's bill again tomorrow, then delete ${STACK}-setup."
