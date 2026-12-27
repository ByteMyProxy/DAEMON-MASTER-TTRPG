import { createContext, useContext } from 'react';

/** A class with its own color names (index.css). What is drawn outside its parent (dialog, select list) takes it from here. */
export const ThemeScope = createContext<string | undefined>(undefined);
export const useThemeScope = () => useContext(ThemeScope);
