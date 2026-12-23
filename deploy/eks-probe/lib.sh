# shellcheck shell=bash
# Shared by the scripts of the EKS isolation measurement. Everything they make
# carries the name werft-eks-probe or the tag werft-probe=eks-isolation, in
# us-west-2.
#
# In order, as the runner role of setup.yaml (AWS_PROFILE):
#   1. the account's owner creates the stack werft-eks-probe-setup from setup.yaml
#   2. schedule.sh              deletes booked before there is anything to delete
#   3. up.sh <this address>/32  the cluster, refused without step 2
#   4. OUT_DIR=<dir> measure.sh the scenes
#   5. down.sh                  delete, and prove that nothing is left
set -euo pipefail

export AWS_REGION=us-west-2 AWS_PAGER=""
STACK=werft-eks-probe
# Hours from schedule.sh to each delete: one, and two more for a delete that
# fails halfway.
# shellcheck disable=SC2034 # read by the scripts that source this
DELETE_HOURS=(6 7 8)

# Nothing reaches AWS before this passes. There is no flag to skip it.
confirm() { # confirm <what is about to happen>
  local answer
  echo "$1"
  printf 'Type %s to go on: ' "$STACK"
  read -r answer || answer=""
  [ "$answer" = "$STACK" ] || {
    echo "Stopped. AWS was not called."
    exit 1
  }
}

setup_output() { # setup_output <name>
  aws cloudformation describe-stacks --stack-name "${STACK}-setup" --output text \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue"
}

# Stacks of that name that are not wholly deleted, with their status.
stacks_left() { # stacks_left <name>
  aws cloudformation list-stacks --output text \
    --query "StackSummaries[?StackName=='$1' && StackStatus!='DELETE_COMPLETE'].[StackName,StackStatus]"
}
