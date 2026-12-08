import FilterMenu, { type FilterMenuProps } from '../FilterMenu';

export default function LiveFilterMenu(props: FilterMenuProps) {
  return <FilterMenu {...props} live/>;
}
