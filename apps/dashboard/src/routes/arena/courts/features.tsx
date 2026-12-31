import { Button } from "@quadraai/ui/components/button";
import { Input } from "@quadraai/ui/components/input";
import { XIcon } from "lucide-react";
import { useState } from "react";
import { FormField } from "@/components/form";

const MAX = 20;

/** Lista livre de recursos, como "Rede regulável". */
export function Features({
  value,
  onChange,
}: {
  value: string[];
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string>();
  const add = () => {
    const name = text.trim().replace(/\s+/g, " ");
    if (!name) return;
    if (name.length < 2) return setError("Use pelo menos 2 letras.");
    if (value.some((item) => item.toLowerCase() === name.toLowerCase())) {
      return setError("Este recurso já está na lista.");
    }
    onChange([...value, name]);
    setText("");
    setError(undefined);
  };
  return (
    <div className="flex flex-col gap-3">
      <FormField label="Outros recursos" error={error}>
        {(control) => (
          <div className="flex gap-2">
            <Input
              {...control}
              value={text}
              maxLength={40}
              placeholder="Rede regulável"
              autoComplete="off"
              disabled={value.length >= MAX}
              onChange={(event) => {
                setText(event.target.value);
                setError(undefined);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter") return;
                event.preventDefault();
                add();
              }}
            />
            <Button
              type="button"
              variant="outline"
              onClick={add}
              disabled={!text.trim() || value.length >= MAX}
            >
              Incluir
            </Button>
          </div>
        )}
      </FormField>
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-2">
          {value.map((name) => (
            <li
              key={name}
              className="flex max-w-full items-center rounded-md bg-accent pl-2.5 text-sm"
            >
              <span className="min-w-0 truncate">{name}</span>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="max-sm:size-11"
                aria-label={`Remover ${name}`}
                onClick={() => onChange(value.filter((item) => item !== name))}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
