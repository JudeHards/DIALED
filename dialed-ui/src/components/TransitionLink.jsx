import { forwardRef } from 'react';
import { Link, NavLink } from 'react-router-dom';
import { useTransitionProps } from '../lib/transitions';

export const TransitionLink = forwardRef(function TransitionLink({ to, onClick, ...props }, ref) {
  return <Link ref={ref} to={to} {...props} {...useTransitionProps(to, onClick)}/>;
});

export const TransitionNavLink = forwardRef(function TransitionNavLink({ to, onClick, ...props }, ref) {
  return <NavLink ref={ref} to={to} {...props} {...useTransitionProps(to, onClick)}/>;
});
