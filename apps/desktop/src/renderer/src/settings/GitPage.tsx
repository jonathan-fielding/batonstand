import {
  ARCHIVE_ON_MERGE_SETTING,
  AUTO_RENAME_SETTING,
  BRANCH_PREFIX_SETTING,
  BRANCH_RENAME_PROMPT_SETTING,
  BRANCH_TEMPLATE_SETTING,
  branchTemplateProblem,
  DELETE_BRANCH_SETTING,
  isBranchPrefix,
} from '@batonstand/protocol'

import { Row, TextSetting, Toggle } from './controls.tsx'

/** Personal → Git: how workspaces' branches are named and tidied away. */
export function GitPage() {
  return (
    <>
      <Row
        title="Branch name prefix"
        description="Put before the branch name of each new workspace, such as your initials followed by a slash."
      >
        <TextSetting
          settingKey={BRANCH_PREFIX_SETTING}
          label="Branch name prefix"
          placeholder="alex/"
          problem={(value) =>
            isBranchPrefix(value) ? undefined : 'Git can’t start a branch name with that.'
          }
        />
      </Row>
      <Row
        title="Branch name format"
        description="Optional. How a renamed branch is laid out, using {type}, {ticketId} and {description}. Parts that can’t be filled in, such as a ticket when there is none, are left out with their separator."
      >
        <TextSetting
          settingKey={BRANCH_TEMPLATE_SETTING}
          label="Branch name format"
          placeholder="{type}/{ticketId}-{description}"
          problem={branchTemplateProblem}
        />
      </Row>
      <Row
        title="Automatically rename new branches"
        description="After a workspace’s first message, give its branch a name that says what the work is."
      >
        <Toggle settingKey={AUTO_RENAME_SETTING} label="Automatically rename new branches" />
      </Row>
      <Row
        title="Branch rename preferences"
        description="Optional. Added to the request for a branch name, such as “start with the ticket number”."
      >
        <TextSetting
          settingKey={BRANCH_RENAME_PROMPT_SETTING}
          label="Branch rename preferences"
          placeholder="Start with the ticket number"
          rows={3}
        />
      </Row>
      <Row
        title="Delete branch on archive"
        description="Delete a workspace’s local branch when you archive it. Its commits are kept, and unarchiving restores them to a new branch. A repository can choose differently."
      >
        <Toggle settingKey={DELETE_BRANCH_SETTING} label="Delete branch on archive" />
      </Row>
      <Row
        title="Archive on merge"
        description="Archive a workspace once its pull request is merged, here or on GitHub. Not while agents are running in it, or while it has other pull requests open. A repository can choose differently."
      >
        <Toggle settingKey={ARCHIVE_ON_MERGE_SETTING} label="Archive on merge" />
      </Row>
    </>
  )
}
