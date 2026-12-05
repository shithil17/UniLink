import { createFileRoute } from "@tanstack/react-router";
import CgpaPage from "@/features/cgpa/components/CgpaPage";

export const Route = createFileRoute("/cgpa")({
  component: CgpaPage,
});
