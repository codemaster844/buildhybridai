import { createContext } from 'preact';
import { useContext } from 'preact/hooks';
import type { Controller } from '../app/controller';

export const ControllerContext = createContext<Controller | null>(null);

export function useController(): Controller {
  const c = useContext(ControllerContext);
  if (!c) throw new Error('ControllerContext missing');
  return c;
}
