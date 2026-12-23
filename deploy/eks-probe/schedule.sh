#!/usr/bin/env bash
# Books the deletes of the cluster stack, before that stack exists: 6, 7 and 8
# hours from now, run by EventBridge Scheduler whether or not this computer is
# on. AWS documents no example of a schedule deleting a stack, so an empty
# stack goes first: only once a schedule has deleted it are the three booked.
#
#   deploy/eks-probe/schedule.sh <AWS account number>
# shellcheck source=lib.sh
. "$(dirname "$0")/lib.sh"

account="${1:?the number of the AWS account to use}"
EMPTY="${STACK}-empty"

confirm "$account" "This makes an empty stack and four schedules in ${AWS_REGION}. They cost nothing."

stack_role="$(setup_output StackRoleArn)"
schedule_role="$(setup_output ScheduleRoleArn)"

book() { # book <schedule> <stack> <seconds from now>
  local at target
  at="$(jq -nr --argjson s "$3" 'now + $s | strftime("at(%Y-%m-%dT%H:%M:%S)")')"
  target="$(jq -nc --arg role "$schedule_role" --arg stack "$2" '{
    Arn: "arn:aws:scheduler:::aws-sdk:cloudformation:deleteStack",
    RoleArn: $role,
    Input: ({StackName: $stack} | tojson)
  }')"
  # A name already taken is an error: an earlier run's deletes would end this
  # run's cluster early. down.sh clears them.
  aws scheduler create-schedule --name "$1" --schedule-expression "$at" \
    --schedule-expression-timezone UTC --flexible-time-window Mode=OFF \
    --target "$target" >/dev/null
  echo "booked: $1 $at UTC"
}

aws cloudformation create-stack --stack-name "$EMPTY" --role-arn "$stack_role" \
  --template-body '{"Resources": {"Nothing": {"Type": "AWS::CloudFormation::WaitConditionHandle"}}}' >/dev/null
aws cloudformation wait stack-create-complete --stack-name "$EMPTY"
book "${STACK}-try" "$EMPTY" 120
for ((i = 0; i < 40; i++)); do
  left="$(stacks_left "$EMPTY")"
  [ -z "$left" ] && break
  sleep 15
done
if [ -n "$left" ]; then
  echo "The schedule did not delete the empty stack (${left}). Nothing else was booked: do not start the cluster." >&2
  exit 1
fi
echo "A schedule deleted the empty stack."

for hours in "${DELETE_HOURS[@]}"; do
  book "${STACK}-delete-${hours}h" "$STACK" "$((hours * 3600))"
done
