import { Link } from "@tanstack/react-router";
import { EmptyState } from "../ui";

export function NotFoundPage() {
  return (
    <EmptyState
      title="Page not found"
      description="That page doesn't exist or has moved."
      action={
        <Link to="/" className="text-sm font-medium underline underline-offset-4">
          Go to Home
        </Link>
      }
    />
  );
}
