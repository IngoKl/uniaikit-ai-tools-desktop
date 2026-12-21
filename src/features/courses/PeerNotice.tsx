/**
 * The one-time notice that the course shows other learners the person's name
 * in „Lernende“ (`CourseView.learners_notice_due`). „Verstanden“ ends it;
 * „Mich ausblenden“ ends it and hides the person. Either answer is the
 * platform's to store.
 */
import {
  Button,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  MessageBarTitle,
} from "@fluentui/react-components";
import { useTranslation } from "react-i18next";
import { ErrorState } from "@/components/ErrorState";
import { useAnswerLearnersNotice } from "./courses";

export function PeerNotice({ courseId }: { courseId: string }) {
  const { t } = useTranslation();
  const answer = useAnswerLearnersNotice(courseId);
  return (
    <>
      <MessageBar
        intent="info"
        layout="multiline"
        role="region"
        aria-label={t("courses.peers.noticeTitle")}
      >
        <MessageBarBody>
          <MessageBarTitle>{t("courses.peers.noticeTitle")}</MessageBarTitle>
          {t("courses.peers.noticeText")}
        </MessageBarBody>
        <MessageBarActions>
          <Button disabledFocusable={answer.isPending} onClick={() => answer.mutate(false)}>
            {t("courses.peers.understood")}
          </Button>
          <Button disabledFocusable={answer.isPending} onClick={() => answer.mutate(true)}>
            {t("courses.peers.hide")}
          </Button>
        </MessageBarActions>
      </MessageBar>
      {answer.isError && <ErrorState error={answer.error} />}
    </>
  );
}
