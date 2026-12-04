export default function ReportReasonText(props: { reason: string }) {
  return (
    <span className="whitespace-pre-line break-words">{props.reason}</span>
  );
}
