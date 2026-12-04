import { useState, type ReactNode } from "react";
import { Inbox } from "lucide-react";
import {
  Alert,
  Badge,
  Button,
  Card,
  CardBody,
  CardHeader,
  Checkbox,
  Dialog,
  EmptyState,
  ErrorState,
  Field,
  Input,
  LoadingState,
  PageHeader,
  Select,
  Skeleton,
  Table,
  Td,
  Textarea,
  Th,
  THead,
  Tr,
} from "../ui";

const COLORS = [
  ["ink", "bg-ink"],
  ["ink-soft", "bg-ink-soft"],
  ["muted", "bg-muted"],
  ["subtle", "bg-subtle"],
  ["line-strong", "bg-line-strong"],
  ["line", "bg-line"],
  ["hover", "bg-hover"],
  ["canvas", "bg-canvas"],
  ["paper", "bg-paper"],
  ["success", "bg-success"],
  ["warning", "bg-warning"],
  ["danger", "bg-danger"],
  ["info", "bg-info"],
] as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader title={title} />
      <CardBody className="flex flex-col gap-4">{children}</CardBody>
    </Card>
  );
}

/** A living reference of every building block Quickle's screens are made from. */
export function DesignSystemPage() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <PageHeader title="Design system" description="The building blocks every Quickle screen uses. Black and white; colour only carries meaning." />
      <div className="flex flex-col gap-6">
        <Section title="Colours">
          <div className="grid grid-cols-3 gap-3 sm:grid-cols-5 lg:grid-cols-7">
            {COLORS.map(([name, cls]) => (
              <div key={name} className="flex flex-col gap-1.5">
                <div className={`h-12 rounded-md border border-line ${cls}`} />
                <span className="font-mono text-xs text-muted">{name}</span>
              </div>
            ))}
          </div>
        </Section>

        <Section title="Type">
          <p className="text-2xl font-semibold tracking-tight">Page title, 24px semibold</p>
          <p className="text-base font-semibold">Section title, 16px semibold</p>
          <p className="text-sm">Body text, 14px. Used for almost everything.</p>
          <p className="text-xs text-muted">Hint text, 12px muted.</p>
          <p className="font-mono text-sm">Monospace: +1 555 010 0199 · ABCDE-FGHJK</p>
        </Section>

        <Section title="Buttons">
          <div className="flex flex-wrap items-center gap-2">
            <Button>Primary</Button>
            <Button variant="secondary">Secondary</Button>
            <Button variant="ghost">Ghost</Button>
            <Button variant="danger">Danger</Button>
            <Button loading>Saving</Button>
            <Button disabled>Disabled</Button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm">Small</Button>
            <Button size="md">Medium</Button>
            <Button size="lg">Large</Button>
          </div>
        </Section>

        <Section title="Inputs">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Text" hint="A helpful hint.">{(p) => <Input {...p} placeholder="Type here" />}</Field>
            <Field label="With error" error="This field is required.">{(p) => <Input {...p} />}</Field>
            <Field label="Select">
              {(p) => (
                <Select {...p} defaultValue="b">
                  <option value="a">Option A</option>
                  <option value="b">Option B</option>
                </Select>
              )}
            </Field>
            <Field label="Disabled">{(p) => <Input {...p} disabled value="Can't change this" readOnly />}</Field>
            <div className="sm:col-span-2">
              <Field label="Text area">{(p) => <Textarea {...p} placeholder="Longer text" />}</Field>
            </div>
          </div>
          <Checkbox label="A checkbox" defaultChecked />
        </Section>

        <Section title="Badges and alerts">
          <div className="flex flex-wrap gap-2">
            <Badge>Neutral</Badge>
            <Badge tone="solid">Solid</Badge>
            <Badge tone="success">Delivered</Badge>
            <Badge tone="warning">Queued</Badge>
            <Badge tone="danger">Failed</Badge>
          </div>
          <Alert tone="info" title="Information">Something worth knowing.</Alert>
          <Alert tone="success" title="Success">It worked.</Alert>
          <Alert tone="warning" title="Warning">Check this before continuing.</Alert>
          <Alert tone="danger" title="Error">Something failed.</Alert>
        </Section>

        <Section title="Table">
          <div className="-mx-5">
            <Table>
              <THead>
                <tr>
                  <Th>Name</Th>
                  <Th>Phone</Th>
                  <Th>Status</Th>
                </tr>
              </THead>
              <tbody>
                <Tr>
                  <Td className="font-medium">Sample contact</Td>
                  <Td className="font-mono text-xs">+1 555 010 0199</Td>
                  <Td>
                    <Badge tone="success">Opted in</Badge>
                  </Td>
                </Tr>
                <Tr>
                  <Td className="font-medium">Another contact</Td>
                  <Td className="font-mono text-xs">+1 555 010 0142</Td>
                  <Td>
                    <Badge>No consent recorded</Badge>
                  </Td>
                </Tr>
              </tbody>
            </Table>
          </div>
        </Section>

        <Section title="Dialog">
          <div>
            <Button variant="secondary" onClick={() => setOpen(true)}>
              Open dialog
            </Button>
          </div>
          <Dialog
            open={open}
            onOpenChange={setOpen}
            title="Confirm an action"
            description="Dialogs always say what will happen and offer a way out."
            footer={
              <>
                <Button variant="secondary" onClick={() => setOpen(false)}>
                  Cancel
                </Button>
                <Button onClick={() => setOpen(false)}>Confirm</Button>
              </>
            }
          />
        </Section>

        <Section title="Empty, loading and error states">
          <div className="grid gap-4 lg:grid-cols-3">
            <div className="rounded-md border border-line">
              <EmptyState icon={<Inbox size={20} />} title="No conversations yet" description="When someone texts you, it shows up here." />
            </div>
            <div className="rounded-md border border-line">
              <LoadingState />
              <div className="flex flex-col gap-2 px-6 pb-6">
                <Skeleton className="h-4 w-3/4" />
                <Skeleton className="h-4 w-1/2" />
              </div>
            </div>
            <div className="rounded-md border border-line">
              <ErrorState message="We couldn't load this. Your data is safe." onRetry={() => undefined} />
            </div>
          </div>
        </Section>
      </div>
    </>
  );
}
